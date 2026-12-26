import { Worker } from "node:worker_threads";
import type { Altered, Comparison } from "../types.js";
import { EXAMPLES, TOO_MUCH, type Directions } from "./exact.js";
import { engine, matchesWholeText, parse, type Regex } from "./syntax.js";
import type { Job, Message } from "./worker.js";

/** Milliseconds for the exact comparison, and for trying the samples. Together they are the 2 seconds that one pair of regexes gets. */
const STAGE = 1000;
/** Making the samples does not run the regexes, so it cannot hang. It only takes longer on a busy computer. */
const PREPARE = 10_000;

interface Outcome {
  exact?: Directions;
  because?: string;
  lost: string[];
  gained: string[];
  /** Differences found with texts from the project's own tests. */
  own: Set<string>;
  altered: Altered[];
  tried: number;
  /** Why the samples did not finish. */
  stopped?: string;
}

/** Compare two regexes in another thread, because a slow regex can only be stopped from outside. */
export async function compareRegexes(before: Regex, after: Regex, texts: string[] = []): Promise<Comparison> {
  for (const [side, regex] of [["old", before], ["new", after]] as const) {
    try {
      engine(regex);
    } catch (error) {
      return unknown(`The ${side} regex is not valid. ${(error as Error).message}`);
    }
  }
  let outcome = await run({ before, after, texts, exact: true });
  if (!outcome) {
    outcome = (await run({ before, after, texts, exact: false }))!;
    outcome.because = TOO_MUCH;
  }
  return conclude(before, after, outcome);
}

const unknown = (summary: string): Comparison => ({ certainty: "unknown", lost: [], gained: [], summary });

/** Run both stages. Gives nothing when the exact comparison had to be stopped, because the samples then need a new thread. */
function run(job: Omit<Job, "progress">): Promise<Outcome | undefined> {
  return new Promise((resolve) => {
    const progress = new SharedArrayBuffer(4);
    const worker = new Worker(new URL("./worker.js", import.meta.url), {
      workerData: { ...job, progress } satisfies Job,
      resourceLimits: { maxOldGenerationSizeMb: 512 },
      // Options of the main program, such as --input-type, can keep a thread from starting.
      execArgv: [],
    });
    const outcome: Outcome = { lost: [], gained: [], own: new Set(), altered: [], tried: 0 };
    let sampling = !job.exact;
    let list: string[] = [];
    let timer: NodeJS.Timeout | undefined;
    let stage = 0;

    const finish = (result: Outcome | undefined): void => {
      clearTimeout(timer);
      stage++;
      worker.removeAllListeners();
      // An error while the thread is being stopped must not end the program.
      worker.on("error", () => {});
      void worker.terminate();
      resolve(result);
    };
    const stop = (reason: string): void => finish(sampling ? { ...outcome, tried: Atomics.load(new Int32Array(progress), 0) >> 1, stopped: reason } : undefined);
    const late = (): void => {
      const at = Atomics.load(new Int32Array(progress), 0);
      const text = list[at >> 1];
      if (text === undefined) stop(`Making samples took more than ${PREPARE / 1000} seconds`);
      // Many samples can be slow together, so this names the one that was being tried.
      else stop(`The ${at % 2 ? "new" : "old"} regex was still busy after ${STAGE / 1000} second, with ${clip(text)}`);
    };
    const allow = (time: number): void => {
      clearTimeout(timer);
      const current = ++stage;
      // An answer that came in while this program was busy still counts, so it is read first.
      timer = setTimeout(() => setImmediate(() => current === stage && late()), time);
    };
    worker.on("error", (error: Error) => stop(`The comparison broke off with an error (${error.message})`));
    worker.on("message", (message: Message) => {
      switch (message.type) {
        case "ready":
          return allow(sampling ? PREPARE : STAGE);
        case "exact":
          outcome.exact = { lost: message.lost, gained: message.gained };
          sampling = true;
          return allow(PREPARE);
        case "not-exact":
          outcome.because = message.because;
          sampling = true;
          return allow(PREPARE);
        case "samples":
          list = message.texts;
          return allow(STAGE);
        case "lost":
        case "gained":
          outcome[message.type].push(message.text);
          if (message.own) outcome.own.add(message.text);
          return;
        case "altered":
          outcome.altered.push(message.altered);
          return;
        case "done":
          return finish({ ...outcome, tried: list.length });
      }
    });
  });
}

const number = (value: number): string => value.toLocaleString("en-US");

function conclude(before: Regex, after: Regex, { exact, because, lost, gained, own, altered, tried, stopped }: Outcome): Comparison {
  const notes = notesFor(before, after);
  let result = { lost, gained };
  let certainty: Comparison["certainty"] = "sampled";
  if (exact) {
    // An empty side has no example that JavaScript could confirm, so the samples must agree with it.
    const wrong = (["lost", "gained"] as const).some((side) => !exact[side].length && { lost, gained }[side].length);
    const unchecked = Boolean(stopped) && (!exact.lost.length || !exact.gained.length);
    // A text from the project says more to the reader than one that was made up. The samples fill up the list, because
    // the exact comparison gives one text for each situation: "x" for `[xy]`, but not "y".
    const best = (proven: string[], tested: string[]): string[] => [...new Set([...tested.filter((text) => own.has(text)), ...proven, ...tested])].slice(0, EXAMPLES);
    result = { lost: best(exact.lost, lost), gained: best(exact.gained, gained) };
    if (wrong) because = "a mistake in the comparison library, which the samples showed";
    else if (unchecked) because = "samples that did not finish";
    else certainty = "exact";
  }
  if (stopped) {
    if (!exact && !result.lost.length && !result.gained.length && !altered.length) return { ...unknown(`${stopped}, so nothing is known.`), notes };
    notes.push(`${stopped}, so the samples stopped after ${number(tried)}.`);
  }
  return {
    certainty,
    ...result,
    altered,
    summary: summary(certainty, result, altered, tried, matchesWholeText(before) && matchesWholeText(after)),
    ...(certainty === "sampled" && because && { because }),
    samples: tried,
    notes,
  };
}

const clip = (text: string): string => (text.length > 40 ? `a text of ${number(text.length)} characters that starts with ${JSON.stringify(text.slice(0, 30))}` : JSON.stringify(text));

/** What was found, in words that claim no more than was checked. */
function summary(certainty: Comparison["certainty"], { lost, gained }: Directions, altered: Altered[], tried: number, whole: boolean): string {
  const tests = `${number(tried)} samples`;
  if (certainty === "exact") {
    if (lost.length && gained.length) return "Some text matches only before, and some only now.";
    if (lost.length) return "Stricter: everything that matches now also matched before.";
    if (gained.length) return "Looser: everything that matched before still matches.";
    if (whole) return "Matches exactly the same text.";
    if (altered.length) return "Matches in exactly the same strings, but the matched part is different.";
    return `Matches in exactly the same strings. No difference in the matched part found in ${tests}.`;
  }
  if (lost.length && gained.length) return "Some text matches only before, and some only now.";
  if (lost.length) return `Some text no longer matches. No new matches found in ${tests}.`;
  if (gained.length) return `Some text matches only now. No lost matches found in ${tests}.`;
  if (altered.length) return `The matched part is different. No string that matches only before or only now found in ${tests}.`;
  return `No difference found in ${tests}.`;
}

function notesFor(before: Regex, after: Regex): string[] {
  const notes: string[] = [];
  const [old, now] = [before, after].map((regex) => groups(regex));
  if (JSON.stringify(old) !== JSON.stringify(now)) notes.push(`Captured groups changed: ${listed(old!)} before, ${listed(now!)} now. Code that reads them may be affected.`);
  else if (now!.length) notes.push("What the groups capture was not compared.");
  for (const [flag, effect] of [
    ["g", "how many matches replace, match and exec go through"],
    ["y", "where a search may start"],
  ] as const) {
    const [had, has] = [before.flags.includes(flag), after.flags.includes(flag)];
    if (had !== has) notes.push(`The ${flag} flag was ${has ? "added" : "removed"}. It changes ${effect}.`);
  }
  return notes;
}

const groups = (regex: Regex): string[] => {
  const found: string[] = [];
  const visit = (node: object): void => {
    const { type, name } = node as { type?: string; name?: string | null };
    if (type === "CapturingGroup") found.push(name ?? "");
    for (const key of ["alternatives", "elements", "element"]) for (const child of [(node as Record<string, object>)[key] ?? []].flat()) visit(child);
  };
  visit(parse(regex));
  return found;
};

function listed(names: string[]): string {
  const named = names.filter(Boolean);
  return `${names.length || "none"}${named.length ? ` (${named.join(", ")})` : ""}`;
}
