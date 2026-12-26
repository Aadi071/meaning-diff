import { RB } from "@gruhn/regex-utils";
import { engine, forLibrary, letters, NotExact, type Regex } from "./syntax.js";

export type Library = typeof RB;
type Language = ReturnType<Library>;
type Node = Language["regex"];

export interface Directions {
  lost: string[];
  gained: string[];
}

export const EXAMPLES = 3;
const MOST_STATES = 3000;
/** How far the library's expressions may grow. Those that grow further hardly ever come to an end. */
const MOST_GROWTH = 1000;
/** Above this size, the library's own answer takes too long. */
const LARGE = 300;
export const TOO_MUCH = "an exact comparison that needs too much time or memory";
const MISTAKE = "a mistake in the comparison library, which JavaScript's own engine showed";

/**
 * What only one of two regexes matches, worked out by the library and checked with JavaScript's own engine.
 * Throws when the result is not certain.
 *
 * The search goes through texts from short to long, one for each situation that the two regexes can be in together.
 * JavaScript checks what the library says about both of them at every step. That also protects a result without
 * differences, which has no example to confirm.
 *
 * `time` is a limit for the search in milliseconds. Reading the regexes comes on top.
 */
export function compareExactly(before: Regex, after: Regex, library: Library = RB, time = Infinity): Directions {
  const [written, rewritten] = [forLibrary(before), forLibrary(after)];
  const old = library(written);
  // Reading takes the library most of its time. After a change such as `\/` to `/`, there is only one regex to read.
  const now = written.source === rewritten.source ? old : library(rewritten);
  const [oldEngine, newEngine] = [engine(before), engine(after)];
  const alphabet = letters([before, after]);

  const largest = Math.max(size(old.regex), size(now.regex));
  const most = MOST_GROWTH + 2 * largest;
  const found: Directions = { lost: [], gained: [] };
  const seen = new Set([key(old, now)]);
  const queue: [text: string, old: Language, now: Language][] = [["", old, now]];
  const end = performance.now() + time;
  for (const [text, was, is] of queue) {
    if (performance.now() > end) throw new NotExact(TOO_MUCH);
    const [matched, matches] = [oldEngine.test(text), newEngine.test(text)];
    if (matched !== acceptsEmpty(was.regex) || matches !== acceptsEmpty(is.regex)) throw new NotExact(MISTAKE);
    if (matched !== matches) {
      const list = matched ? found.lost : found.gained;
      if (list.length < EXAMPLES) list.push(text);
    }
    if (found.lost.length === EXAMPLES && found.gained.length === EXAMPLES) break;
    if (seen.size > MOST_STATES) {
      if (found.lost.length && found.gained.length) break;
      throw new NotExact(TOO_MUCH);
    }
    for (const letter of alphabet) {
      const char = letter(text.length);
      const [nextOld, nextNow] = [was.derivative(char), is.derivative(char)];
      if (isNothing(nextOld.regex) && isNothing(nextNow.regex)) {
        // The library says that nothing can match from here. One more letter shows whether it gave up too early.
        const more = ["", ...alphabet.map((last) => last(text.length + 1))].map((last) => text + char + last);
        if (more.some((longer) => oldEngine.test(longer) || newEngine.test(longer))) throw new NotExact(MISTAKE);
        continue;
      }
      const state = key(nextOld, nextNow);
      if (seen.has(state)) continue;
      if (size(nextOld.regex, most) > most || size(nextNow.regex, most) > most) throw new NotExact(TOO_MUCH);
      seen.add(state);
      queue.push([text + char, nextOld, nextNow]);
    }
  }
  // A side without examples was searched to the end. The library's own answer is a second opinion on it.
  for (const [side, rest] of [["lost", () => old.without(now)], ["gained", () => now.without(old)]] as const) {
    if (!found[side].length && largest <= LARGE && isEmpty(rest) === false) throw new NotExact("a difference that could not be confirmed with an example");
  }
  return found;
}

/** Gives nothing when the library gives up, which it does for long repeats such as `{1,31}`. */
function isEmpty(language: () => Language): boolean | undefined {
  try {
    return language().isEmpty();
  } catch {
    return undefined;
  }
}

const key = (old: Language, now: Language): string => `${old.regex.hash} ${now.regex.hash}`;
const isNothing = (node: Node): boolean => node.type === "literal" && node.charset.type === "empty";

/** The number of parts of an expression. Counting stops above `most`. */
function size(node: Node, most = Infinity): number {
  const rest = [node];
  let count = 0;
  for (let part = rest.pop(); part && count <= most; part = rest.pop()) {
    count++;
    if ("inner" in part) rest.push(part.inner);
    else if ("left" in part) rest.push(part.left, part.right);
  }
  return count;
}

function acceptsEmpty(node: Node): boolean {
  switch (node.type) {
    case "epsilon":
    case "star":
      return true;
    case "literal":
      return false;
    case "concat":
    case "intersection":
      return acceptsEmpty(node.left) && acceptsEmpty(node.right);
    case "union":
      return acceptsEmpty(node.left) || acceptsEmpty(node.right);
    case "complement":
      return !acceptsEmpty(node.inner);
  }
}
