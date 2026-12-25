import type { AST } from "@eslint-community/regexpp";
import { parse, type Regex } from "./syntax.js";

export const SAMPLES = 5000;
const LONGEST = 5000;
/** Characters in all samples together. Very long ones would otherwise use up the time that is meant for testing. */
const MOST_TEXT = 500_000;
const FROM_TESTS = 1000;

const PRINTABLE = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
/** Characters that regexes often get wrong: line breaks, other spaces, letters with odd upper and lower case, and emoji. */
const UNUSUAL = ["\n", "\t", "\r", "\u00a0", "\u2028", "é", "É", "ß", "ı", "ſ", "\u212a", "λ", "я", "日", "٣", "😀"];

type Random = () => number;

/** Random numbers that are the same on every run, so that a comment does not change for no reason. */
function randomFrom(seed: string): Random {
  let state = 0;
  for (const char of seed) state = (Math.imul(state, 31) + char.codePointAt(0)!) | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/**
 * Texts to try both regexes on: the project's own, texts made from each regex, and small edits of all of them.
 * The project's texts come first, then the shortest, because the first differences found are the ones that are shown.
 * `own` is how many of them come from the project.
 */
export function samples(before: Regex, after: Regex, own: string[] = [], count = SAMPLES): { texts: string[]; own: number } {
  const random = randomFrom(`${before.source}/${before.flags}/${after.source}/${after.flags}`);
  const pick = <T>(list: ArrayLike<T>): T => list[Math.floor(random() * list.length)]!;
  const patterns = [parse(before), parse(after)];
  const special = [...new Set(patterns.flatMap(charactersIn))];
  const makers = [before, after].map((regex, i) => maker(regex, patterns[i]!, special, random));
  const pool = [...special, ...special, ..."abcxyz019AZ_- .", ...UNUSUAL];

  const first = shortestFirst([...new Set(own)].filter((text) => text.length <= 500)).slice(0, FROM_TESTS);
  const all = new Set(["", ...first]);
  const seeds = [...first];
  let size = 0;
  for (let i = 0; i < count * 4 && all.size < count && size < MOST_TEXT; i++) {
    const make = i < count / 2 || !seeds.length || random() < 0.3;
    const text = make ? makers[i % 2]!() : edit(pick(seeds), pool, pick, random);
    size += text.length;
    if (text.length > LONGEST || all.has(text)) continue;
    all.add(text);
    seeds.push(text);
  }
  const known = new Set(first);
  return { texts: [...first, ...shortestFirst([...all].filter((text) => !known.has(text)))], own: first.length };
}

/** How hard the start of a text is to read: letters and digits are easy, then come capitals, signs, and everything else. */
function oddness(text: string): number {
  let sum = 0;
  for (const char of text.slice(0, 50)) sum += /[a-z0-9]/.test(char) ? 0 : /[A-Z]/.test(char) ? 1 : /[-_.@/ ]/.test(char) ? 2 : /[!-~]/.test(char) ? 3 : 9;
  return sum;
}

function shortestFirst(texts: string[]): string[] {
  const scored = texts.map((text) => ({ text, score: oddness(text) }));
  return scored.sort((a, b) => a.text.length - b.text.length || a.score - b.score || (a.text < b.text ? -1 : 1)).map(({ text }) => text);
}

/** The characters named in a regex, and their neighbours, which are often just outside a range. */
function charactersIn(pattern: AST.Pattern): string[] {
  const codes = new Set<number>();
  const visit = (node: object): void => {
    for (const [key, value] of Object.entries(node)) {
      if (key === "parent" || key === "resolved" || key === "references") continue;
      for (const child of [value].flat()) if (typeof child === "object" && child) visit(child);
    }
    const { type, value } = node as AST.Node & { value?: number };
    if (type === "Character") for (const code of [value! - 1, value!, value! + 1]) if (code >= 0 && code <= 0x10ffff) codes.add(code);
  };
  visit(pattern);
  return [...codes].map((code) => String.fromCodePoint(code));
}

/** Small changes of the kind that make a text just match, or just not match. */
function edit(text: string, pool: string[], pick: <T>(list: ArrayLike<T>) => T, random: Random): string {
  const at = Math.floor(random() * (text.length + 1));
  const [head, tail] = [text.slice(0, at), text.slice(at)];
  const char = pick(pool);
  switch (Math.floor(random() * 14)) {
    case 0:
    case 1:
      return head + char + tail;
    case 2:
    case 3:
      return head + char + tail.slice(1);
    case 4:
      return head + tail.slice(1);
    case 5:
      return head + tail.slice(0, 1) + tail;
    case 6:
      return char + text;
    case 7:
      return text + char;
    case 8:
      return text.toUpperCase();
    case 9:
      return head + tail.slice(0, 1).toUpperCase() + tail.slice(1).toLowerCase();
    case 10:
      return text + pick(["\n", " ", "x", "\nx"]);
    case 11:
      return pick(["\n", " ", "x", "x\n"]) + text;
    case 12:
      return text + pick(["", " ", "\n", char]) + text;
    default:
      return pick([head, tail]);
  }
}

/** Make texts that a regex is likely to match. Lookarounds and word boundaries are not guaranteed, because samples are tested anyway. */
function maker(regex: Regex, pattern: AST.Pattern, special: string[], random: Random): () => string {
  const flags = regex.flags.replace(/[gyd]/g, "");
  const pick = <T>(list: ArrayLike<T>): T => list[Math.floor(random() * list.length)]!;
  const known = new Map<string, string[]>();
  let groups = new Map<AST.CapturingGroup, string>();
  let room = LONGEST;

  /** Characters that a class matches, found by asking JavaScript. Readable ones are listed more than once. */
  const members = (raw: string): string[] => {
    let list = known.get(raw);
    if (!list) {
      const test = new RegExp(`^(?:${raw})$`, flags);
      list = [...PRINTABLE, ...PRINTABLE.filter((char) => /[a-z0-9]/.test(char)).flatMap((char) => [char, char, char]), ...UNUSUAL, ...special].filter((char) => test.test(char));
      for (let code = 0; !list.length && code <= 0x1ffff; code += 7) if (test.test(String.fromCodePoint(code))) list.push(String.fromCodePoint(code));
      known.set(raw, list);
    }
    return list;
  };
  const alternatives = (list: AST.Alternative[]): string => pick(list).elements.map(make).join("");
  const repeat = ({ min, max, element }: AST.Quantifier): string => {
    const most = max === Infinity ? min + 1 + Math.floor(random() * 5) : max;
    const times = pick([min, min, min + 1, most, most - 1, min + Math.floor(random() * (most - min + 1))]);
    let text = "";
    for (let i = 0; i < Math.min(Math.max(times, min), most) && room > 0; i++) text += make(element);
    return text;
  };
  const make = (node: AST.Element): string => {
    switch (node.type) {
      case "Character": {
        room--;
        const char = String.fromCodePoint(node.value);
        if (!flags.includes("i") || random() < 0.5) return char;
        return char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase();
      }
      case "CharacterSet":
      case "CharacterClass":
      case "ExpressionCharacterClass": {
        room--;
        const list = members(node.raw);
        return list.length ? pick(list) : "";
      }
      case "Group":
        return alternatives(node.alternatives);
      case "CapturingGroup": {
        const text = alternatives(node.alternatives);
        groups.set(node, text);
        return text;
      }
      case "Backreference": {
        const text = [node.resolved].flat().map((group) => groups.get(group)).find((value) => value !== undefined) ?? "";
        room -= text.length;
        return text;
      }
      case "Quantifier":
        return repeat(node);
      case "Assertion":
        if (node.kind === "lookahead" || node.kind === "lookbehind") return random() < (node.negate ? 0.2 : 0.5) ? alternatives(node.alternatives) : "";
        return node.kind !== "word" && flags.includes("m") && random() < 0.3 ? "\n" : "";
    }
  };
  return () => {
    groups = new Map();
    room = LONGEST;
    return alternatives(pattern.alternatives);
  };
}
