import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import { check, type Options } from "../dist/index.js";
import type { Change, Report } from "../dist/types.js";

const created: string[] = [];

afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

export function temporaryFolder(): string {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "meaning-diff-test-")));
  created.push(dir);
  return dir;
}

/** File contents by path. `null` deletes a file. */
export type Files = Record<string, string | null>;

export function write(dir: string, files: Files): void {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    if (content === null) rmSync(file, { recursive: true });
    else {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
  }
}

export const git = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

export function commit(dir: string, message: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** A repo with the first version on `main`, and the second one on `change`, which is checked out. */
export function repo(before: Files, after: Files): string {
  const dir = temporaryFolder();
  git(dir, "init", "--quiet", "-b", "main");
  write(dir, before);
  commit(dir, "before");
  git(dir, "checkout", "--quiet", "-b", "change");
  write(dir, after);
  commit(dir, "after");
  return dir;
}

export const run = (dir: string, options: Partial<Options> = {}): Promise<Report> => check({ dir, base: "main", ...options });

export const compareFiles = (before: Files, after: Files): Promise<Report> => run(repo(before, after));

/** The parts of a change that say what was paired. */
export const brief = ({ address, before, after }: Change): string => `${address}: ${before.text} -> ${after.text}`;

const CLI = path.resolve(import.meta.dirname, "../dist/cli.js");

/** Run the real command. */
export function cli(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, ...env } });
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

export const readText = (file: string): string => readFileSync(file, "utf8");
