import { Cron } from "croner";
import { expect, test } from "vitest";
import { countRuns, parseSchedule } from "../dist/cron/schedule.js";
import { compareExactly } from "../dist/regex/exact.js";
import { engine, letters, NotExact, parse } from "../dist/regex/syntax.js";
import { everyText, literal, randomRegexes } from "./random-regex.js";

const TEXTS = everyText(["a", "b", "-", "1", "\n"], 4);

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
      result = compareExactly(before, after);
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

test("the letters for examples cover every group of characters", () => {
  const regexes = [/[^a-f]\s./, /\w[\u00e0-\u00ff]\n/];
  const tests = [/[^a-f]/, /[a-f]/, /\s/, /./, /\w/, /[\u00e0-\u00ff]/, /\n/];
  const kind = (char: string): string => tests.map((regex) => Number(regex.test(char))).join("");
  const covered = new Set(letters(regexes.map((regex) => parse(regex))).map((letter) => kind(letter(0))));
  for (let code = 0; code <= 0xffff; code++) if (!covered.has(kind(String.fromCharCode(code)))) throw new Error(`U+${code.toString(16)} is not covered`);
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
