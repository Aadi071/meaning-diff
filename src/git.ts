import { execFile, execFileSync, spawn, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { SetupError } from "./types.js";

const execute = promisify(execFile);

export async function git(root: string, ...args: string[]): Promise<string> {
  const { stdout } = await execute("git", args, { cwd: root, maxBuffer: 1 << 30, windowsHide: true });
  return stdout;
}

const attempt = async (root: string, ...args: string[]): Promise<string | undefined> => {
  try {
    return (await git(root, ...args)).trim() || undefined;
  } catch {
    return undefined;
  }
};

const list = (output: string): string[] => output.split("\0").filter(Boolean);

export async function findRoot(dir: string): Promise<string> {
  const root = existsSync(dir) ? await attempt(dir, "rev-parse", "--show-toplevel") : undefined;
  if (!root) throw new SetupError(`Not a Git repository: ${dir}`);
  return realpathSync.native(root);
}

export async function commitOf(root: string, ref: string): Promise<string> {
  // A CI checkout often has only the remote branch.
  for (const name of [ref, `origin/${ref}`]) {
    const commit = name.startsWith("-") ? undefined : await attempt(root, "rev-parse", "--verify", "--quiet", `${name}^{commit}`);
    if (commit) return commit;
  }
  throw new SetupError(`Git does not know "${ref}". In GitHub Actions, set "fetch-depth: 0" on actions/checkout.`);
}

/** Where the two branches split. Newer commits on the base branch are not part of the change. */
export async function splitPoint(root: string, base: string, head: string): Promise<string> {
  const commit = await attempt(root, "merge-base", base, head);
  if (commit) return commit;
  throw new SetupError(
    `Git finds no common commit for ${base.slice(0, 9)} and ${head.slice(0, 9)}. ` +
      `In GitHub Actions, set "fetch-depth: 0" on actions/checkout.`,
  );
}

export interface PullRequest {
  number: number;
  baseSha: string;
  headSha: string;
}

/** The base commit of a pull request, also in the shallow clone that actions/checkout makes. */
export async function pullRequestBase(root: string, { baseSha, headSha }: PullRequest): Promise<string> {
  // The raw commit names its parents, even when a shallow clone does not have them.
  const parents = [...(await git(root, "cat-file", "commit", "HEAD")).matchAll(/^parent (\w+)$/gm)].map((match) => match[1]!);
  const merged = parents[1] === headSha ? parents[0] : undefined;
  await fetchMissing(root, merged ?? baseSha);
  return merged ?? splitPoint(root, await commitOf(root, baseSha), "HEAD");
}

async function fetchMissing(root: string, commit: string): Promise<void> {
  if (await attempt(root, "cat-file", "-t", commit)) return;
  try {
    // Only a shallow clone can lack the commit, so a depth of 1 does not cut off any history.
    await git(root, "fetch", "--quiet", "--no-tags", "--depth=1", "origin", commit);
  } catch {
    throw new SetupError(`Could not get the base commit ${commit.slice(0, 9)}. Set "fetch-depth: 0" on actions/checkout.`);
  }
}

/** A changed file, with its old and new path. One of them is missing when the file was added or deleted. */
export interface ChangedFile {
  before?: string;
  after?: string;
}

/** Files that differ between a commit and `head`, or the working folder. */
export async function changedFiles(root: string, base: string, head?: string): Promise<ChangedFile[]> {
  const [changed, untracked] = await Promise.all([
    git(root, "diff", "--name-status", "-z", "--find-renames", "--no-ext-diff", "--ignore-submodules", base, ...(head ? [head] : [])),
    head ? "" : git(root, "ls-files", "-z", "--others", "--exclude-standard"),
  ]);
  const files: ChangedFile[] = [];
  const parts = list(changed);
  while (parts.length) {
    const status = parts.shift()!;
    const file = parts.shift()!;
    if (status.startsWith("R")) files.push({ before: file, after: parts.shift()! });
    else if (status.startsWith("C")) files.push({ after: parts.shift()! });
    else files.push({ ...(status !== "A" && { before: file }), ...(status !== "D" && { after: file }) });
  }
  return [...files, ...list(untracked).map((after) => ({ after }))];
}

/** Read files from a commit with one Git program, or from the working folder. Files that are not there are left out. */
export async function readFiles(root: string, commit: string | undefined, files: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (commit === undefined) {
    for (const file of files) {
      const full = path.join(root, file);
      // A link could lead out of the repo.
      if (existsSync(full) && lstatSync(full).isFile()) found.set(file, readFileSync(full, "utf8"));
    }
    return found;
  }
  // Git reads one name per line.
  const names = files.filter((file) => !file.includes("\n"));
  if (!names.length) return found;
  const output = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn("git", ["cat-file", "--batch"], { cwd: root, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", () => resolve(Buffer.concat(chunks)));
    child.stdin.on("error", () => {});
    child.stdin.end(names.map((file) => `${commit}:${file}\n`).join(""));
  });
  let at = 0;
  for (const file of names) {
    const end = output.indexOf(10, at);
    const size = /^\w+ blob (\d+)$/.exec(output.toString("utf8", at, end))?.[1];
    at = end + 1;
    if (size === undefined) continue;
    found.set(file, output.toString("utf8", at, at + Number(size)));
    at += Number(size) + 1;
  }
  return found;
}

/** Reads single files from a commit, or from the working folder, each of them once. */
export function fileReader(root: string, commit: string | undefined, most: number): (file: string) => string | undefined {
  const known = new Map<string, string | undefined>();
  let paths: Set<string> | undefined;
  const readOne = (file: string): string | undefined => {
    if (commit === undefined) {
      const full = path.join(root, file);
      // A link could lead out of the repo.
      return existsSync(full) && lstatSync(full).isFile() ? readFileSync(full, "utf8") : undefined;
    }
    const options: ExecFileSyncOptionsWithStringEncoding = { cwd: root, encoding: "utf8", maxBuffer: 1 << 30, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] };
    paths ??= new Set(list(execFileSync("git", ["ls-tree", "-r", "-z", "--name-only", commit], options)));
    // Starting Git takes some time, so this is limited.
    return paths.has(file) && most-- > 0 ? execFileSync("git", ["cat-file", "blob", `${commit}:${file}`], options) : undefined;
  };
  return (file) => {
    if (!known.has(file)) known.set(file, readOne(file));
    return known.get(file);
  };
}

/** All imports of files in the repo, such as `./tags`. */
export async function allImports(root: string, commit: string | undefined): Promise<{ file: string; wanted: string }[]> {
  const pattern = `(from|require[[:space:]]*\\()[[:space:]]*["']\\.[^"']*["']`;
  const files = ["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts"].map((ending) => `*.${ending}`);
  // Git fails when nothing is found.
  const output = (await attempt(root, "grep", "-z", "-o", "--no-line-number", "--no-column", "--no-color", "-I", "-E", "-e", pattern, ...(commit ? [commit] : ["--untracked"]), "--", ...files)) ?? "";
  return output.split("\n").flatMap((line) => {
    const [name, found] = line.split("\0");
    const wanted = found?.slice(found.search(/["']/) + 1, -1);
    return name && wanted ? [{ file: commit ? name.slice(commit.length + 1) : name, wanted }] : [];
  });
}

/** Files that contain one of these words. */
export async function filesWith(root: string, commit: string | undefined, words: string[]): Promise<string[]> {
  const args = ["grep", "-z", "-l", "-I", "-F", ...words.flatMap((word) => ["-e", word])];
  // Git fails when nothing is found.
  const output = (await attempt(root, ...args, ...(commit ? [commit] : ["--untracked"]))) ?? "";
  return list(output).map((file) => (commit ? file.slice(commit.length + 1) : file));
}
