import { describe, expect, test } from "vitest";
import { compareCrons, compareRegexes, markdown, text, type Change, type Report } from "../dist/index.js";
import { findCrons } from "../dist/cron/find.js";
import { parseSchedule, type System } from "../dist/cron/schedule.js";
import { pair, type Item } from "../dist/pair.js";
import { compareExactly } from "../dist/regex/exact.js";
import { findRegexes, stringsIn } from "../dist/regex/find.js";
import { samples } from "../dist/regex/samples.js";
import { headline } from "../dist/report.js";
import { compareFiles, repo, run, write } from "./fixture.js";

const found = (code: string, path = "a.ts"): string[] => findRegexes({ path, text: code }).map(({ address, line, text }) => `${line} ${address}: ${text}`);

describe("finding regexes", () => {
  test("each one gets the names around it", () => {
    const code = `#!/usr/bin/env node
export default class Form { static #re = /a/; "my-key" = /b/; check(x = /c/) { return x.replace(/d/g, ""); } }
module.exports.PHONE = /e/;
this.rules = { email: { test: /f/ }, ["x" + 1]: /g/, 7: /h/ };
/top/.test(s);
const { a = /i/ } = {};
@dec class D { constructor(@Inject() y) { const inner = () => /j/; } }`;
    expect(found(code)).toEqual(["2 Form.#re: /a/", "2 Form.my-key: /b/", "2 Form.check.x: /c/", "2 Form.check: /d/g", "3 module.exports.PHONE: /e/", "4 this.rules.email.test: /f/", "4 this.rules: /g/", "4 this.rules.7: /h/", "5 : /top/", "6 a: /i/", "7 D.constructor.inner: /j/"]);
  });

  test("each kind of file is read with its own syntax", () => {
    expect(found("const a = <T,>(x: T) => /a/;", "a.ts")).toEqual(["1 a: /a/"]);
    expect(found("const a = <div>{/a/.source}</div>;", "a.tsx")).toEqual(["1 a: /a/"]);
    expect(found("const a = <div>{/a/.source}</div>;", "a.jsx")).toEqual(["1 a: /a/"]);
    expect(found("return /a/;\n", "a.cjs")).toEqual(["1 : /a/"]);
    expect(found("const x = <Foo>y; const a = /a/v;", "a.mts")).toEqual(["1 a: /a/v"]);
  });

  test("a regex built from variables is kept as code", () => {
    expect(found("const a = new RegExp(`^${x}`,\n  'i'); const b = new RegExp(/b/i, 'g'); const c = new RegExp(/c/i); const d = new RegExp('d', f); new RegExp();")).toEqual([
      "1 a: new RegExp(`^${x}`, 'i')",
      "2 b: /b/g",
      "2 c: /c/i",
      "2 d: new RegExp('d', f)",
    ]);
  });

  test("strings of a test file are examples, but import paths are not", () => {
    expect(stringsIn({ path: "a.test.ts", text: 'import x from "./x"; export * from "y"; ok("a", `b`, `c${d}`); // "e"' })).toEqual(["a", "b"]);
    expect(stringsIn({ path: "a.test.ts", text: "const = ;" })).toEqual([]);
  });
});

describe("pairing", () => {
  const item = (address: string, value: string, file = "a.ts"): Item => ({ address, value, text: value, line: 1, file, key: `${file} ${address}` });
  const names = ({ changed, added, removed }: ReturnType<typeof pair>) => ({ changed: changed.map(({ before, after, guessed }) => `${before.text}>${after.text}${guessed ? "?" : ""}`), added: added.map(({ text }) => text), removed: removed.map(({ text }) => text) });

  test("equal items of one name are matched first, whatever their order", () => {
    expect(names(pair([item("f", "a"), item("f", "b"), item("f", "c")], [item("f", "new"), item("f", "c"), item("f", "a"), item("f", "b")]))).toEqual({ changed: [], added: ["new"], removed: [] });
    expect(names(pair([item("f", "a"), item("f", "b")], [item("f", "a"), item("f", "x")]))).toEqual({ changed: ["b>x"], added: [], removed: [] });
  });

  test("the most alike ones are paired, and the result is in the order of the new code", () => {
    // Real changes in highlight.js and jspec: something new was added in front.
    const [hex, dec] = ["/0[xX][0-9a-fA-F]+([pP][+-]?\\d+)?[Li]?/", "/(\\d+(\\.\\d*)?|\\.\\d+)([eE][+-]?\\d+)?[Li]?/"];
    const [newHex, newDec] = ["/0[xX][0-9a-fA-F]+(?:[pP][+-]?\\d+)?[Li]?/", "/(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?[Li]?/"];
    const start = "/[^a-zA-Z0-9._]/";
    expect(names(pair([item("f", hex), item("f", dec)], [item("f", start), item("f", newDec), item("f", start), item("f", newHex)]))).toEqual({ changed: [`${dec}>${newDec}`, `${hex}>${newHex}`], added: [start, start], removed: [] });
  });

  test("one that was removed is not paired with something new in another place", () => {
    // This happened in this repo: `/^foo$/i` left a list, and an unrelated regex was added further down.
    const [first, last] = [item("", "/\\bfoo\\b/"), item("", "/^foo$/m")];
    expect(names(pair([first, item("", "/^foo$/i"), last], [first, last, item("", "/still busy after 1 second/")]))).toEqual({ changed: [], added: ["/still busy after 1 second/"], removed: ["/^foo$/i"] });
    // In the same place, it can be the new version, although it looks different.
    expect(names(pair([first, item("", "/^foo$/i"), last], [first, item("", "/still busy/"), last]))).toEqual({ changed: ["/^foo$/i>/still busy/"], added: [], removed: [] });
  });

  test("a pair is a guess when another one would be just as good", () => {
    expect(names(pair([item("s", "0 1 * * *"), item("s", "0 2 * * *")], [item("s", "0 3 * * *"), item("s", "0 4 * * *")])).changed).toEqual(["0 1 * * *>0 3 * * *?", "0 2 * * *>0 4 * * *?"]);
    expect(names(pair([item("s", "0 1 * * *"), item("s", "0 2 * * *")], [item("s", "0 1 * * 1"), item("s", "0 2 * * 1")])).changed).toEqual(["0 1 * * *>0 1 * * 1", "0 2 * * *>0 2 * * 1"]);
  });

  test("many changes of one name do not take long", () => {
    const list = (count: number, end: string): Item[] => Array.from({ length: count }, (_, i) => item("f", `/^item ${i} ${end}$/`));
    const start = performance.now();
    for (const count of [300, 1000]) expect(pair(list(count, "old"), list(count, "new")).changed).toHaveLength(count);
    expect(performance.now() - start).toBeLessThan(20_000);
  });

  test("changes that do not look alike are paired by place, and marked as a guess", () => {
    expect(names(pair([item("f", "a"), item("f", "b")], [item("f", "x"), item("f", "y"), item("f", "z")]))).toEqual({ changed: ["a>x?", "b>y?"], added: ["z"], removed: [] });
  });

  test("an equal item under another name or in another file has only moved", () => {
    expect(names(pair([item("OLD", "a"), item("B", "b")], [item("NEW", "a"), item("B", "c", "b.ts")]))).toEqual({ changed: [], added: ["c"], removed: ["b"] });
  });
});

describe("comparing regexes", () => {
  test("the matched part counts, not only whether there is a match", async () => {
    const result = await compareRegexes(/\d{5}/, /\d{5}(?:-\d{4})?/, ["zip 12345-6789"]);
    expect(result).toMatchObject({ certainty: "exact", lost: [], gained: [], summary: "Matches in exactly the same strings, but the matched part is different." });
    expect(result.altered![0]).toEqual({ example: "zip 12345-6789", before: "12345", after: "12345-6789" });
    expect((await compareRegexes(/a+b/, /aa*b/)).summary).toMatch(/^Matches in exactly the same strings\. No difference in the matched part found in [\d,]+ samples\.$/);
  });

  test("flags are part of the comparison", async () => {
    expect(await compareRegexes(/^foo$/, /^foo$/i)).toMatchObject({ certainty: "exact", lost: [] });
    expect((await compareRegexes(/^foo$/, /^foo$/i)).gained[0]).toMatch(/[FO]/);
    expect(await compareRegexes(/a.b/, /a.b/s)).toMatchObject({ certainty: "exact", lost: [] });
    expect((await compareRegexes(/^a$/, /^a$/m)).gained[0]).toMatch(/\n/);
    const g = await compareRegexes(/^a$/, /^a$/g);
    expect([g.certainty, g.notes!.join()]).toEqual(["exact", expect.stringContaining("The g flag was added")]);
  });

  test("the i flag is compared exactly", async () => {
    expect(await compareRegexes(/^[a-f0-9]+$/i, /^[A-F\d]+$/i)).toMatchObject({ certainty: "exact", summary: "Matches exactly the same text." });
    expect(await compareRegexes(/^[a-z]+$/i, /^[a-zA-Z]+$/)).toMatchObject({ certainty: "exact", summary: "Matches exactly the same text." });
    // A range that crosses the letters, and a character class that leaves a letter out.
    expect((await compareRegexes(/^[Z-a]$/i, /^[Z-a]$/)).lost.sort()).toEqual(["A", "z"]);
    expect((await compareRegexes(/^[^a]$/, /^[^a]$/i)).lost).toEqual(["A"]);
  });

  test("the samples add examples that the exact comparison takes for the same as another", async () => {
    // A real change in date-fns. "十月" and "10月" lead to the same situation, but both are worth showing.
    const { certainty, gained } = await compareRegexes(/^(十[二一]|\d|1[12])月/i, /^(十[二一]?|\d|1[0-2])月/i);
    expect(certainty).toBe("exact");
    expect(gained).toEqual(expect.arrayContaining(["十月", "10月"]));
  });

  test("changed groups are mentioned", async () => {
    expect((await compareRegexes(/^(?<year>\d+)-(\d+)$/, /^(\d+)-(?:\d+)$/)).notes).toEqual(["Captured groups changed: 2 (year) before, 1 now. Code that reads them may be affected."]);
    expect((await compareRegexes(/^(a)$/, /^(b)$/)).notes).toEqual(["What the groups capture was not compared."]);
  });

  test("a regex that is too large for the exact comparison is sampled", async () => {
    const result = await compareRegexes(/^x{0,1900}$/, /^x{0,1800}$/);
    expect(result).toMatchObject({ certainty: "sampled", because: "a repeat count over 1,000" });
    expect(result.lost[0]!.length).toBeGreaterThan(1800);
    expect(result.gained).toEqual([]);
  });

  test("a length limit does not make the exact comparison too large", () => {
    // The first is from markdown-it. The library alone gives up on these.
    expect(compareExactly(/^([a-z][a-z0-9+.\-]{1,31}):([^<>\x00-\x20]*)$/, /^([a-z][a-z0-9+.-]{1,31}):([^<>\x00-\x20]*)$/)).toEqual({ lost: [], gained: [] });
    expect(compareExactly(/^[a-z.]{1,31}:/, /^[a-z.]{1,30}:/)).toEqual({ lost: [expect.stringMatching(/^[a-z]{31}:$/)], gained: [] });
    expect(compareExactly(/^.{0,255}$/, /^.{1,255}$/)).toEqual({ lost: [""], gained: [] });
  });

  test("the reason for samples tells size from syntax", async () => {
    expect((await compareRegexes(/a.{20}b/, /a.{21}b/)).because).toBe("an exact comparison that needs too much time or memory");
    expect((await compareRegexes(/^(?:.|\n(?!x))+$/, /^(?:.|\n(?!y))+$/)).because).toBe("syntax that the comparison library does not support");
  });

  test("samples do not change between runs, and the project's own texts come first", () => {
    const [a, b] = [/^[\p{L}\d]+@\w+(?=x)x$/iu, /(?<q>["']).*?\k<q>|\bz/];
    const first = samples(a, b, ["own text", "x"]);
    expect(first).toEqual(samples(a, b, ["own text", "x"]));
    expect(first.texts.slice(0, 2)).toEqual(["x", "own text"]);
    expect(first.own).toBe(2);
    expect(first.texts).toHaveLength(5000);
    expect(new Set(first.texts).size).toBe(5000);
    for (const regex of [a, b]) expect(first.texts.filter((text) => regex.test(text)).length).toBeGreaterThan(100);
  });
});

describe("cron", () => {
  const now = new Date("2026-12-25T10:00:00Z");
  const compare = (before: string, after: string, system: System = "cron", zones: (string | undefined)[] = []) =>
    compareCrons({ schedule: before, system, ...(zones[0] && { timeZone: zones[0] }) }, { schedule: after, system, ...(zones[1] && { timeZone: zones[1] }) }, now);

  test.for<[string, string, System]>([
    ["0 9 * * MON-FRI", "0 9 * * 1,2,3-5", "github"],
    ["20/15 * * * *", "20,35,50 * * * *", "github"],
    ["0 0 * * 7", "0 0 * * sun", "cron"],
    ["0 0 ? * *", "@daily", "kubernetes"],
    ["*/90 * * * *", "0 * * * *", "cron"],
    ["0 0 1-31 * *", "0 0 * * *", "cron"],
  ])("%s and %s are the same schedule", ([before, after, system]) => {
    expect(compare(before, after, system)).toMatchObject({ certainty: "exact", lost: [], gained: [], summary: "Runs at exactly the same times." });
  });

  test("a full list of days is not the same as *, when the other day field is set", () => {
    const result = compare("0 0 * * 1", "0 0 1-31 * 1");
    expect(result.summary).toContain("4 → 28");
    expect(result.gained).toEqual(["Sat 26 Dec 00:00", "Sun 27 Dec 00:00", "Tue 29 Dec 00:00"]);
  });

  test.for<[string, System, string]>([
    ["0 0 * * 7", "kubernetes", '"7" is not a valid day of the week.'],
    ["@daily", "github", 'GitHub does not support "@daily".'],
    ["5-1 * * * *", "cron", "goes backwards"],
    ["* * * *", "cron", "does not have five fields"],
    ["60 * * * *", "cron", '"60" is not a valid minute.'],
    ["*/0 * * * *", "cron", '"*/0" is not a valid minute.'],
    ["{{ .Values.cron }}", "kubernetes", "does not have five fields"],
    ["1-2-3 * * * *", "cron", "is not a valid minute"],
    [", * * * *", "cron", "is not a valid minute"],
  ])("%s is refused for %s", ([schedule, system, message]) => {
    expect(() => parseSchedule(schedule, system)).toThrow(message);
    expect(compare("0 0 * * *", schedule, system)).toMatchObject({ certainty: "unknown", summary: expect.stringContaining("The new schedule is not valid") as string });
  });

  test("a new time zone is a difference, also when the fields are equal", () => {
    expect(compare("0 2 * * *", "0 2 * * *", "github", [undefined, "America/New_York"])).toMatchObject({
      altered: [{ example: "Sat 26 Dec 02:00", before: "UTC", after: "America/New_York" }],
      summary: "Runs at the same times on the clock. The time zone changed from UTC to America/New_York, so the runs move.",
    });
    expect(compare("0 2 * * *", "0 2 * * *", "github", [undefined, "Etc/UTC"]).summary).toBe("Runs at exactly the same times.");
    expect(compare("0 2 * * *", "0 2 * * *", "kubernetes", [undefined, "Etc/UTC"]).summary).toContain("so the runs may move");
    expect(compare("0 2 * * *", "0 2 * * *", "github", [undefined, "Mars/Base"])).toMatchObject({ certainty: "unknown", summary: expect.stringContaining("Mars/Base") as string });
  });

  test("a star with a step in a day field is only certain for Kubernetes", () => {
    expect(compare("0 0 */2 * 1", "0 0 * * 1", "github")).toMatchObject({ certainty: "unknown", notes: [expect.any(String), expect.stringContaining("GitHub does not document")] });
    expect(compare("0 0 */2 * 1", "0 0 * * 1", "kubernetes")).toMatchObject({ certainty: "exact" });
  });

  test("schedules that never run, or rarely", () => {
    expect(compare("0 0 30 2 *", "0 0 31 2 *").summary).toBe("Neither schedule ever runs.");
    expect(compare("0 0 1 2 *", "0 0 31 2 *").notes).toEqual(["The new schedule never runs, because no day matches it."]);
    expect(compare("0 0 29 2 *", "0 0 28 2 *").lost[0]).toBe("Tue 29 Feb 2028 00:00");
  });

  test("schedules are found in workflows and in every CronJob of a file, and nowhere else", () => {
    const list = (path: string, text: string) => findCrons({ path, text }).map(({ address, line, text }) => `${line} ${address}: ${text}`);
    const workflow = 'on:\n  push:\n  schedule:\n    - cron: "0 1 * * *"\n      timezone: Europe/Berlin\n    - cron: 0 2 * * *\n';
    expect(list(".github/workflows/a.yml", workflow)).toEqual(["4 schedule: 0 1 * * * (Europe/Berlin)", "6 schedule: 0 2 * * *"]);
    expect(list(".github/workflows/a.yml", "on: [push]\n")).toEqual([]);
    expect(list("docs/a.yml", workflow)).toEqual([]);
    const job = (name: string, indent = ""): string => `${indent}kind: CronJob\n${indent}metadata: { name: ${name}, namespace: ops }\n${indent}spec: { schedule: "@daily" }\n`;
    expect(list("k8s.yaml", `${job("a")}---\nkind: List\nitems:\n  -\n${job("b", "    ")}---\nkind: Service\n`)).toEqual(["3 CronJob ops/a: @daily", "10 CronJob ops/b: @daily"]);
    expect(() => findCrons({ path: "chart.yaml", text: "kind: CronJob\nspec:\n  schedule: {{ .Values.x }}\n" })).toThrow("a schedule is not plain text");
  });
});

describe("the whole check", () => {
  test("uncommitted and new files count, and a file that cannot be read is listed", async () => {
    const dir = repo({ "a.js": "const A = /a/;\n", "b.js": "const B = /b/;\n" }, {});
    write(dir, { "a.js": "const A = /b/;\r\n", "b.js": "const B = = /c/;\n", "new.js": "const N = /n/;\n", "lib.min.js": "x=/y/", "big.js": `/a/;${" ".repeat(1_000_001)}` });
    const report = await run(dir);
    expect(report.changes.map(({ address }) => address)).toEqual(["A"]);
    expect(report.added.map(({ file }) => file)).toEqual(["new.js"]);
    // Without its new version, everything in b.js would look removed.
    expect(report.removed).toEqual([]);
    expect(report.unread.map(({ file }) => file).sort()).toEqual(["b.js", "big.js"]);
    expect(headline(report)).toContain("2 files could not be checked.");
  });

  test("a named commit is checked instead of the working folder, from where the branches split", async () => {
    const dir = repo({ "a.js": "const A = /a/;\n" }, { "a.js": "const A = /b/;\n" });
    write(dir, { "a.js": "const A = /c/;\n" });
    expect((await run(dir, { head: "change" })).changes[0]!.after.text).toBe("/b/");
    expect((await run(dir)).changes[0]!.after.text).toBe("/c/");
    await expect(run(dir, { base: "nope" })).rejects.toThrow('Git does not know "nope"');
  });

  test("text from the project's tests is used as an example", async () => {
    const report = await compareFiles(
      { "src/email.ts": "export const EMAIL = /^\\S+@\\S+$/;\n", "test/email.test.ts": 'import { EMAIL } from "../src/email";\nok(EMAIL.test("root@localhost"));\n' },
      { "src/email.ts": "export const EMAIL = /^\\S+@\\S+\\.\\w+$/;\n" },
    );
    expect(report.changes[0]).toMatchObject({ certainty: "exact", gained: [] });
    expect(report.changes[0]!.lost[0]).toBe("root@localhost");
  });

  test("differences come first, and rewrites without an effect last", async () => {
    const report = await compareFiles({ "a.js": "const A = /^[ab]$/;\nconst B = new RegExp(x);\nconst C = /c/;\n" }, { "a.js": "const A = /^[ba]$/;\nconst B = new RegExp(y);\nconst C = /d/;\n" });
    expect(report.changes.map(({ address }) => address)).toEqual(["C", "B", "A"]);
    expect(headline(report)).toBe("3 regexes changed: 1 with a difference, 1 that could not be compared, 1 without a known difference.");
  });
});

describe("the comment", () => {
  const side = (value: string) => ({ file: "a.js", line: 1, text: value });
  const report = (changes: Partial<Change>[]): Report => ({
    base: "0123456789abcdef", head: "working folder", labels: { regex: { lost: "No longer matches", gained: "Now matches", quote: true } }, added: [], removed: [], unread: [],
    changes: changes.map((change) => ({ kind: "regex", address: "A", before: side("/a/"), after: side("/b/"), certainty: "exact", lost: [], gained: [], ...change })),
  });

  test("text from the repo cannot add markup, links or mentions", () => {
    const evil = "```\n@octocat [x](https://evil.example) <img src=x> `|`";
    const body = markdown(report([{ address: evil, before: side(evil), after: side(evil), lost: [evil], summary: evil, notes: [evil] }]));
    expect(body).not.toMatch(/^```\s*$(?![\s\S]*^```)/m);
    expect(body).toContain("````diff\n- ```\\n@octocat");
    for (const line of body.split("\n").filter((line) => !/^[-+] ```/.test(line))) {
      const outside = line.replace(/(`+)(?!`).*?(?<!`)\1(?!`)/g, "");
      expect(outside).not.toMatch(/@octocat|(?<!\\)<img|(?<!\\)\[x/);
    }
  });

  test("a very long result is replaced by a short one", () => {
    const body = markdown(report([{ summary: "x".repeat(70_000) }]));
    expect(body.length).toBeLessThan(400);
    expect(body).toContain("It is in the log of this job.");
    expect(markdown(report(Array.from({ length: 25 }, () => ({}))))).toContain("<summary>5 more</summary>");
  });

  test("the text output has the same content", () => {
    expect(text(report([{ lost: ["a"], summary: "Stricter." }]))).toBe('a.js:1 > A\n  - /a/\n  + /b/\n  Stricter.\n  No longer matches: "a"\n  Certainty: exact\n\n1 regex changed: 1 with a difference.');
  });
});
