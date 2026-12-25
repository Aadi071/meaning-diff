import { parentPort, workerData } from "node:worker_threads";
import type { Altered } from "../types.js";
import { compareExactly, EXAMPLES, TOO_MUCH, type Directions } from "./exact.js";
import { samples } from "./samples.js";
import { engine, NotExact, type Regex } from "./syntax.js";

export interface Job {
  before: Regex;
  after: Regex;
  /** Texts from the project's own tests. */
  texts: string[];
  /** Whether to try the exact comparison. It is left out when it took too long before. */
  exact: boolean;
  /** Holds twice the number of the current sample, plus 1 for the new regex. So it is known where a regex hangs. */
  progress: SharedArrayBuffer;
}

export type Message =
  | { type: "ready" }
  | ({ type: "exact" } & Directions)
  | { type: "not-exact"; because: string }
  | { type: "samples"; texts: string[] }
  | { type: "lost" | "gained"; text: string; own: boolean }
  | { type: "altered"; altered: Altered }
  | { type: "done" };

const { before, after, texts, exact, progress } = workerData as Job;
const send = (message: Message): void => parentPort!.postMessage(message);

function compare(): Message {
  try {
    return { type: "exact", ...compareExactly(before, after) };
  } catch (error) {
    if (error instanceof NotExact) return { type: "not-exact", because: error.message };
    // Its other errors are about size: too many steps, or too deep for JavaScript.
    const syntax = ["ParseError", "UnsupportedSyntaxError"].includes((error as Error).name);
    return { type: "not-exact", because: syntax ? "syntax that the comparison library does not support" : TOO_MUCH };
  }
}

send({ type: "ready" });
if (exact) send(compare());

const { texts: list, own } = samples(before, after, texts);
send({ type: "samples", texts: list });
const at = new Int32Array(progress);
const [old, now] = [engine(before), engine(after)];
const found = { lost: 0, gained: 0, altered: 0 };
for (const [i, text] of list.entries()) {
  // With the y flag, a regex goes on from the last match.
  old.lastIndex = now.lastIndex = 0;
  Atomics.store(at, 0, i * 2);
  const was = old.exec(text);
  Atomics.store(at, 0, i * 2 + 1);
  const is = now.exec(text);
  if (was && !is && found.lost++ < EXAMPLES) send({ type: "lost", text, own: i < own });
  if (is && !was && found.gained++ < EXAMPLES) send({ type: "gained", text, own: i < own });
  if (was && is && (was[0] !== is[0] || was.index !== is.index) && found.altered++ < EXAMPLES) {
    send({ type: "altered", altered: { example: text, before: was[0], after: is[0] } });
  }
}
Atomics.store(at, 0, list.length * 2);
send({ type: "done" });
