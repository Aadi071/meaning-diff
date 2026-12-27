import { availableParallelism } from "node:os";
import { cron } from "./cron/find.js";
import { allImports, changedFiles, commitOf, fileReader, filesWith, findRoot, pullRequestBase, readFiles, splitPoint, type PullRequest } from "./git.js";
import { importersOf } from "./imports.js";
import { pair, type Item } from "./pair.js";
import { regex } from "./regex/find.js";
import { SetupError, type Change, type Context, type Labels, type MeaningPlugin, type Report, type Single, type SourceFile } from "./types.js";

export interface Options {
  /** Any folder in the repo. */
  dir: string;
  /** Branch, tag or commit to compare with. Not needed with `pullRequest`. */
  base?: string;
  /** Branch, tag or commit to check. Default: the working folder, with uncommitted changes. */
  head?: string;
  pullRequest?: PullRequest;
  /** Plugins to use next to the built-in ones. */
  plugins?: MeaningPlugin[];
}

export const BUILT_IN = [regex, cron] as unknown as MeaningPlugin[];

const LARGEST = 1_000_000;
const TEST_FILE = /(^|\/)(tests?|specs?|__tests__)\/.*\.[cm]?[jt]sx?$|[._-](test|spec)\.[cm]?[jt]sx?$/;
const MOST_TEST_FILES = 20;
/** How many other files are read for the values in them. */
const MOST_OTHER_FILES = 300;

export const labelsOf = ({ labels }: MeaningPlugin): Labels => ({ lost: "No longer included", gained: "Now included", quote: false, ...labels });

export async function check({ dir, base, head, pullRequest, plugins = [] }: Options): Promise<Report> {
  const root = await findRoot(dir);
  const headCommit = head === undefined ? undefined : await commitOf(root, head);
  let baseCommit: string;
  if (base !== undefined) baseCommit = await splitPoint(root, await commitOf(root, base), headCommit ?? "HEAD");
  else if (pullRequest) baseCommit = await pullRequestBase(root, pullRequest);
  else throw new SetupError("Say what to compare with, for example: --base main");

  const all = [...BUILT_IN, ...plugins];
  const report: Report = {
    base: baseCommit,
    head: headCommit ?? "working folder",
    labels: Object.fromEntries(all.map((plugin) => [plugin.kind, labelsOf(plugin)])),
    changes: [],
    added: [],
    removed: [],
    unread: [],
  };

  // Step 1: read both versions of the changed files, and find what changed.
  const wanted = (file?: string): boolean => file !== undefined && all.some((plugin) => plugin.files.test(file));
  const files = (await changedFiles(root, baseCommit, headCommit)).filter(({ before, after }) => wanted(before) || wanted(after));
  const [old, now] = await Promise.all([
    readFiles(root, baseCommit, files.flatMap(({ before }) => before ?? [])),
    readFiles(root, headCommit, files.flatMap(({ after }) => after ?? [])),
  ]);
  const jobs: (() => Promise<Change>)[] = [];
  const tests = testFinder(root, headCommit);
  const touched = new Set(files.flatMap(({ before, after }) => [before ?? [], after ?? []].flat()));
  const readOther = fileReader(root, headCommit, MOST_OTHER_FILES);
  // A file that did not change is the same in both versions.
  const [readOld, readNow] = [old, now].map((texts) => (file: string) => clean(touched.has(file) ? texts.get(file) : readOther(file)));
  const importers = touched.size && all.some(({ dependent }) => dependent) ? [...importersOf(touched, await allImports(root, headCommit))].filter((file) => !touched.has(file)) : [];
  const unchanged = [...(await readFiles(root, headCommit, importers))].filter(([, text]) => text.length <= LARGEST);
  for (const plugin of all) {
    const [left, right]: [Item[], Item[]] = [[], []];
    for (const [path, text] of unchanged) {
      if (!plugin.dependent?.test(text) || !plugin.files.test(path)) continue;
      const texts = new Map([[path, text]]);
      const [before, after] = [find(plugin, path, texts, path, readOld), find(plugin, path, texts, path, readNow)];
      // A file that could not be read has not changed either, so it is not worth a message.
      if (typeof before === "string" || typeof after === "string") continue;
      left.push(...before);
      right.push(...after);
    }
    for (const { before, after } of files) {
      // Without one side, everything on the other side would wrongly look added or removed.
      const sides = [find(plugin, before, old, after ?? before!, readOld), find(plugin, after, now, after ?? before!, readNow)];
      const problem = sides.map((side) => (typeof side === "string" ? side : "")).find(Boolean);
      if (problem) report.unread.push({ file: after ?? before!, problem });
      else for (const [i, list] of [left, right].entries()) list.push(...(sides[i] as Item[]));
    }
    const { changed, added, removed } = pair(left, right);
    const single = ({ file, line, text, address }: Item): Single => ({ kind: plugin.kind, file, line, address, text });
    report.added.push(...added.map(single));
    report.removed.push(...removed.map(single));
    for (const { before, after, guessed } of changed) {
      jobs.push(async () => {
        const result = await plugin.compare(before.value, after.value, { file: after.file, address: after.address, tests });
        const notes = [...(after.notes ?? before.notes ?? []), ...(result.notes ?? []), ...(guessed ? ["Several items changed here, and it is not clear which belong together. These two were paired by their place in the code."] : [])];
        const side = ({ file, line, text }: Item): Change["before"] => ({ file, line, text });
        return { kind: plugin.kind, address: after.address, before: side(before), after: side(after), ...result, notes };
      });
    }
  }

  // Step 2: compare the pairs, a few at a time.
  const results: Change[] = [];
  const queue = jobs.entries();
  const work = async (): Promise<void> => {
    for (const [i, job] of queue) results[i] = await job();
  };
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, work));
  report.changes = results.sort((a, b) => rank(a) - rank(b));
  return report;
}

/** Differences come first, then what could not be compared, then changes without an effect. */
function rank({ certainty, lost, gained, altered }: Change): number {
  if (lost.length || gained.length || altered?.length) return 0;
  return certainty === "unknown" ? 1 : 2;
}

/** The items in one version of a file, or the reason why it could not be read. */
function find(plugin: MeaningPlugin, file: string | undefined, texts: Map<string, string>, key: string, readFile?: (path: string) => string | undefined): Item[] | string {
  const text = file === undefined ? undefined : texts.get(file);
  if (file === undefined || text === undefined || !plugin.files.test(file)) return [];
  if (text.length > LARGEST) return "larger than 1 MB";
  try {
    return plugin.find({ path: file, text: clean(text) }, readFile).map((item) => ({ ...item, file, key: `${key}\0${item.address}` }));
  } catch (error) {
    return (error as Error).message.split("\n")[0]!;
  }
}

const clean = <T extends string | undefined>(text: T): T => text?.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n") as T;

/** Finds test files by the words in them. Each search is done once. */
function testFinder(root: string, commit: string | undefined): Context["tests"] {
  const known = new Map<string, Promise<SourceFile[]>>();
  const search = async (words: string[]): Promise<SourceFile[]> => {
    const files = (await filesWith(root, commit, words)).filter((file) => TEST_FILE.test(file)).sort().slice(0, MOST_TEST_FILES);
    return [...(await readFiles(root, commit, files))].map(([path, text]) => ({ path, text })).filter(({ text }) => text.length <= LARGEST);
  };
  return (words) => {
    const key = words.join("\0");
    if (!known.has(key)) known.set(key, search(words));
    return known.get(key)!;
  };
}
