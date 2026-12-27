import { Cron } from "croner";
import { expect, test } from "vitest";
import { countRuns, parseSchedule } from "../dist/cron/schedule.js";
import { compareExactly } from "../dist/regex/exact.js";
import { engine, forLibrary, letters, NotExact } from "../dist/regex/syntax.js";
import { findRegexes } from "../dist/regex/find.js";
import { randomCode } from "./random-code.js";
import { everyText, literal, randomNumbers, randomRegexes } from "./random-regex.js";

const TEXTS = everyText(["a", "b", "A", "-", "1", "\n"], 4);

// The comparison library makes silent mistakes. This checks that none of them gets through.
test.for([1, 2, 3])("random regexes: exact results agree with JavaScript, seed %i", (seed) => {
  const { pair } = randomRegexes(seed);
  let exact = 0;
  for (let i = 0; i < 250; i++) {
    const [before, after] = pair().map(literal) as [ReturnType<typeof literal>, ReturnType<typeof literal>];
    let engines: RegExp[];
    try {
      engines = [engine(before), engine(after)];
    } catch {
      continue;
    }
    let result: ReturnType<typeof compareExactly>;
    try {
      // Some take the library minutes, so each gets a limit, as in the tool itself.
      result = compareExactly(before, after, undefined, 40);
    } catch (error) {
      // The safe list is there so that this never has to be noticed later.
      if (error instanceof NotExact) expect(error.message).not.toMatch(/mistake|confirmed/);
      continue;
    }
    exact++;
    const [old, now] = engines as [RegExp, RegExp];
    const about = `${JSON.stringify(before)} -> ${JSON.stringify(after)}`;
    if (!result.lost.length) expect(TEXTS.find((text) => old.test(text) && !now.test(text)), about).toBeUndefined();
    if (!result.gained.length) expect(TEXTS.find((text) => now.test(text) && !old.test(text)), about).toBeUndefined();
    for (const text of result.lost) expect([old.test(text), now.test(text)], about).toEqual([true, false]);
    for (const text of result.gained) expect([old.test(text), now.test(text)], about).toEqual([false, true]);
  }
  expect(exact).toBeGreaterThan(50);
});

// A wrong value of a constant would lead to a wrong result about its regex. So each program is run, to see what JavaScript builds.
test.for([1, 2, 3])("random code: constants have the value that JavaScript gives them, seed %i", (seed) => {
  const random = randomNumbers(seed);
  let known = 0;
  for (let i = 0; i < 1500; i++) {
    const code = randomCode(random);
    const lines = code.split("\n");
    const built = new Map<number, Set<string>>();
    let program: (record: (line: number, regex: RegExp) => void) => void;
    try {
      program = new Function("rec", lines.map((line, at) => line.replaceAll("rec(", `rec(${at + 1}, `)).join("\n")) as typeof program;
    } catch {
      // Such as two constants with one name.
      continue;
    }
    try {
      program((line, regex) => built.set(line, (built.get(line) ?? new Set()).add(String(regex))));
    } catch {
      // What was built before the error counts.
    }
    for (const { line, text, value } of findRegexes({ path: "a.js", text: code })) {
      // Lines with more than one regex would need more work to tell them apart.
      if ("code" in value || text === "/r/g" || !built.has(line) || lines[line - 1]!.split("rec(").length !== 2) continue;
      known++;
      expect([...built.get(line)!], `line ${line} of\n${code}`).toContain(text);
    }
  }
  expect(known).toBeGreaterThan(1000);
});

test("the letters for examples cover every group of characters", () => {
  const regexes = [/[^a-f]\s./, /\w[\u00e0-\u00ff]\n/];
  const tests = [/[^a-f]/, /[a-f]/, /\s/, /./, /\w/, /[\u00e0-\u00ff]/, /\n/];
  const kind = (char: string): string => tests.map((regex) => Number(regex.test(char))).join("");
  const covered = new Set(letters(regexes).map((letter) => kind(letter(0))));
  for (let code = 0; code <= 0xffff; code++) if (!covered.has(kind(String.fromCharCode(code)))) throw new Error(`U+${code.toString(16)} is not covered`);
});

test("the i flag treats the same characters as equal as JavaScript does", () => {
  const all = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code));
  const matched = (regex: RegExp, text = all.join("")): string => (text.match(new RegExp(regex.source, `${regex.flags}g`)) ?? []).join("");
  // What the library gets is a text without the flag. The part in brackets is about one character.
  const written = (source: string): RegExp => new RegExp(/^\^\(\?:(.*)\)\$$/s.exec(forLibrary({ source: `^${source}$`, flags: "i" }).source)![1]!);
  const hex = (char: string): string => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
  const cased = all.filter((char) => char.toUpperCase() !== char || char.toLowerCase() !== char);
  expect(cased.length).toBeGreaterThan(2000);
  // Only these can be equal to another one, which the sets below check for all characters.
  const some = cased.join("");
  for (const char of cased) if (matched(written(hex(char)), some) !== matched(new RegExp(hex(char), "i"), some)) throw new Error(`U+${hex(char)} is read in another way`);
  for (const source of ["\\w", "\\W", "\\d", "\\D", "\\s", "\\S", ".", "[^k]", "[a-z]", "[^A-Z]", "[\\W_]", "[^\\W]", "[\\u0080-\\u024f]", "[^\\u0370-\\u04ff]", "[Z-a]", "[\\0-\\uffff]"]) {
    expect(matched(written(source)) === matched(new RegExp(source, "i")), source).toBe(true);
  }
});

test("random schedules: the number of runs agrees with croner", () => {
  let state = 7;
  const below = (n: number): number => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) % 65536 % n;
  const field = (min: number, max: number, rare: boolean): string => {
    const from = min + below(max - min + 1);
    const to = from + below(max - from + 1);
    return ["*", "*", `${from}`, `${from}-${to}`, `${from}-${to}/${1 + below(4)}`, `${from},${to}`, rare ? `*/${2 + below(9)}` : `${from}`][below(7)]!;
  };
  const start = new Date("2026-12-26T00:00:00Z");
  for (let i = 0; i < 150; i++) {
    // Few minutes and hours, because croner needs long for schedules that run often.
    const text = [`${below(60)}`, field(0, 23, true), field(1, 31, false), field(1, 12, true), field(0, 6, false)].join(" ");
    const job = new Cron(text, { timezone: "UTC", paused: true });
    let runs = 0;
    for (let at = job.nextRun(new Date(start.getTime() - 1000)); at && at.getTime() < start.getTime() + 28 * 86_400_000; at = job.nextRun(at)) runs++;
    expect(countRuns(parseSchedule(text, "cron"), start, 28), text).toBe(runs);
  }
});
