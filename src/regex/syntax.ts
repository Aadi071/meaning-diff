import { RegExpParser, visitRegExpAST, type AST } from "@eslint-community/regexpp";

export interface Regex {
  source: string;
  flags: string;
}

export const show = ({ source, flags }: Regex): string => `/${source}/${flags}`;

/** JavaScript's own regex. "g" and "d" do not change whether and where the first match is found. */
export const engine = ({ source, flags }: Regex): RegExp => new RegExp(source, flags.replace(/[gd]/g, ""));

export const parse = ({ source, flags }: Regex): AST.Pattern =>
  new RegExpParser().parsePattern(source, 0, source.length, { unicode: flags.includes("u"), unicodeSets: flags.includes("v") });

/** The regex cannot be compared exactly. The message says what is in the way. */
export class NotExact extends Error {}

type Line = AST.Element[];
type Group = AST.Group | AST.CapturingGroup;

const isGroup = (node?: AST.Element): node is Group => node?.type === "CapturingGroup" || (node?.type === "Group" && !node.modifiers);
const isAnchor = (kind: "start" | "end", node?: AST.Element): boolean => node?.type === "Assertion" && node.kind === kind;

/** The alternatives of a regex. `(^|x)a` becomes `^a` and `xa`, so that anchors are at the ends. */
function lines(pattern: AST.Pattern): Line[] {
  const open = (line: Line): Line[] => {
    for (const at of [0, line.length - 1]) {
      const group = line[at];
      if (!isGroup(group) || !/[$^]/.test(group.raw)) continue;
      const opened = group.alternatives.flatMap(({ elements }) => open([...line.slice(0, at), ...elements, ...line.slice(at + 1)]));
      if (opened.length > 100) throw new NotExact("many anchors in groups");
      return opened;
    }
    return [line];
  };
  return pattern.alternatives.flatMap(({ elements }) => open(elements));
}

const isWhole = (line: Line): boolean => isAnchor("start", line[0]) && isAnchor("end", line.at(-1));

/** True when a match is always the whole text, so that nothing but "match or no match" can differ. */
export function matchesWholeText(regex: Regex): boolean {
  try {
    return !regex.flags.includes("m") && lines(parse(regex)).every(isWhole);
  } catch {
    return false;
  }
}

type Range = [min: number, max: number];

/** For each character, all that the i flag makes equal to it. Characters without such a partner are left out. */
let partners: Map<number, number[]> | undefined;

function findPartners(): Map<number, number[]> {
  const groups = new Map<string, number[]>();
  for (let code = 0; code <= 0xffff; code++) {
    const char = String.fromCharCode(code);
    const upper = char.toUpperCase();
    // Without the u flag, letters such as \u00df keep their form, and none outside ASCII is equal to one inside.
    const form = upper.length > 1 || (code > 127 && upper.charCodeAt(0) < 128) ? char : upper;
    groups.set(form, [...(groups.get(form) ?? []), code]);
  }
  return new Map([...groups.values()].filter((group) => group.length > 1).flatMap((group) => group.map((code) => [code, group])));
}

/** The characters from `min` to `max`. With the i flag, those that differ only in case are added. */
function ranges(min: number, max: number, flags: string): Range[] {
  if (!flags.includes("i")) return [[min, max]];
  partners ??= findPartners();
  const codes = new Set<number>();
  for (let code = min; code <= max; code++) for (const one of partners.get(code) ?? [code]) codes.add(one);
  const joined: Range[] = [];
  for (const code of [...codes].sort((a, b) => a - b)) {
    const last = joined.at(-1);
    if (last?.[1] === code - 1) last[1] = code;
    else joined.push([code, code]);
  }
  return joined;
}

/**
 * Write a regex for the comparison library, using only syntax that it is known to read correctly.
 * The library also takes text around a match to be free of line breaks, so that text is spelled out here.
 */
export function forLibrary(regex: Regex): RegExp {
  const flag = [...regex.flags].find((name) => !"dgis".includes(name));
  if (flag) throw new NotExact(`the ${flag} flag`);
  const any = "[^]*";
  const dot = regex.flags.includes("s") ? "[^]" : ".";

  const unit = (code: number): string => `\\u${code.toString(16).padStart(4, "0")}`;
  // Sets such as \w and \s hold both cases of a letter or none, so the i flag does not change them.
  const listed = (min: number, max = min): string => ranges(min, max, regex.flags).map(([from, to]) => (from === to ? unit(from) : `${unit(from)}-${unit(to)}`)).join("");
  const set = (node: AST.CharacterSet): string => {
    if (node.kind === "property") throw new NotExact("\\p");
    return node.kind === "any" ? dot : node.raw;
  };
  const inClass = (node: AST.CharacterClassElement): string => {
    if (node.type === "Character") return listed(node.value);
    if (node.type === "CharacterClassRange") return listed(node.min.value, node.max.value);
    if (node.type === "CharacterSet") return set(node);
    throw new NotExact("the v flag");
  };
  const all = (nodes: AST.Alternative[]): string => nodes.map(({ elements }) => elements.map(write).join("")).join("|");
  const write = (node: AST.Element): string => {
    switch (node.type) {
      case "Character": {
        // Brackets around every character would make the library clearly slower.
        const all = listed(node.value);
        return all === unit(node.value) ? all : `[${all}]`;
      }
      case "CharacterSet":
        return set(node);
      case "CharacterClass":
        return `[${node.negate ? "^" : ""}${node.elements.map(inClass).join("")}]`;
      case "CapturingGroup":
        return `(?:${all(node.alternatives)})`;
      case "Group":
        if (node.modifiers) throw new NotExact("flags inside the regex");
        return `(?:${all(node.alternatives)})`;
      case "Quantifier": {
        const { min, max, element } = node;
        if (element.type === "Assertion") throw new NotExact("a repeated lookahead");
        if (min > 1000 || (max > 1000 && max !== Infinity)) throw new NotExact("a repeat count over 1,000");
        const part = write(element);
        if (max === Infinity) return `${part}{${min},}`;
        // The library makes `a?a?a?` of `a{0,3}`, which grows out of hand. `(?:a(?:a(?:a)?)?)?` means the same and does not.
        const more = max - min;
        return `${part}{${min}}${`(?:${part}`.repeat(more)}${")?".repeat(more)}`;
      }
      case "Assertion":
        if (node.kind === "lookahead") return `(?${node.negate ? "!" : "="}(?:${all(node.alternatives)})${any})`;
        if (node.kind === "lookbehind") return `(?<${node.negate ? "!" : "="}${any}(?:${all(node.alternatives)}))`;
        throw new NotExact(node.kind === "word" ? node.raw : `${node.raw} in the middle`);
      case "Backreference":
        throw new NotExact("a backreference");
      default:
        throw new NotExact("the v flag");
    }
  };

  const written = lines(parse(regex)).map((line) => {
    const [start, end] = [isAnchor("start", line[0]), isAnchor("end", line.at(-1))];
    const inner = line.slice(start ? 1 : 0, end ? -1 : undefined);
    return `^${start ? "" : any}(?:${inner.map(write).join("")})${end ? "" : any}$`;
  });
  return new RegExp(written.join("|"));
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "1234567890";
/** Characters for examples, the most readable ones first. */
const READABLE = [...LETTERS, ...DIGITS, ...LETTERS.toUpperCase(), ..."-_.@/:+,;=#%&!?*~'\"()[]{}<>|$^`\\ ", ..."é€日"];

/** Picks a character by its position in the text, so that examples look like `12345` and not like `00000`. */
export type Letter = (position: number) => string;

/**
 * One letter for each group of characters that both regexes treat alike.
 * Trying only these is enough to reach every situation that the two can be in.
 */
export function letters(regexes: Regex[]): Letter[] {
  const tests = new Map<string, (char: string) => boolean>();
  const cuts = new Set([0]);
  for (const regex of regexes) {
    const range = (min: number, max: number): void => {
      const all = ranges(min, max, regex.flags);
      for (const [from, to] of all) cuts.add(from).add(to + 1);
      tests.set(all.join(), (char) => all.some(([from, to]) => char.charCodeAt(0) >= from && char.charCodeAt(0) <= to));
    };
    visitRegExpAST(parse(regex), {
      onCharacterEnter: ({ value, parent }) => parent.type !== "CharacterClassRange" && range(value, value),
      onCharacterClassRangeEnter: ({ min, max }) => range(min.value, max.value),
      onCharacterSetEnter: ({ kind, raw }) => {
        if (kind === "property") return;
        const test = new RegExp(kind === "any" ? "." : raw.toLowerCase());
        if (tests.has(test.source)) return;
        tests.set(test.source, (char) => test.test(char));
        let last = false;
        for (let code = 0; code <= 0xffff; code++) {
          const now = test.test(String.fromCharCode(code));
          if (now !== last) cuts.add(code);
          last = now;
        }
      },
    });
  }
  const kind = (char: string): string => [...tests.values()].map((test) => Number(test(char))).join("");
  const groups = new Map<string, string[]>();
  for (const char of READABLE) groups.set(kind(char), [...(groups.get(kind(char)) ?? []), char]);
  for (const code of [...cuts].sort((a, b) => a - b)) {
    const char = String.fromCharCode(code);
    if (code <= 0xffff && !groups.has(kind(char))) groups.set(kind(char), [char]);
  }
  return [...groups.values()].map((chars) => {
    const row = [LETTERS, DIGITS].find((name) => name.includes(chars[0]!)) ?? chars[0]!;
    const used = chars.filter((char) => row.includes(char));
    return (position) => used[position % used.length]!;
  });
}
