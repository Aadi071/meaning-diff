import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Ajv } from "ajv";
import { describe, expect, test } from "vitest";
import { compareCrons, compareRegexes, markdown, text } from "../dist/index.js";
import { compareExactly, type Library } from "../dist/regex/exact.js";
import { NotExact } from "../dist/regex/syntax.js";
import { RB } from "@gruhn/regex-utils";
import { brief, cli, compareFiles, repo, run, temporaryFolder, write } from "./fixture.js";

const compare = (before: RegExp, after: RegExp, texts?: string[]) => compareRegexes(before, after, texts);

test("F1: literals and plain new RegExp text are found, and nothing in comments or strings", async () => {
  const report = await compareFiles(
    { "a.ts": 'const A = /a/;\nconst B = new RegExp("b\\\\d", "i");\nconst C = RegExp(`c`);\nconst D = new RegExp(String.raw`\\d` + "d");\n// const E = /e/;\nconst F = "/f/";\n' },
    { "a.ts": 'const A = /aa/;\nconst B = new RegExp("b\\\\w", "i");\nconst C = RegExp(`cc`);\nconst D = new RegExp(String.raw`\\d` + "dd");\n// const E = /ee/;\nconst F = "/ff/";\n' },
  );
  expect(report.changes.map(brief).sort()).toEqual(["A: /a/ -> /aa/", "B: /b\\d/i -> /b\\w/i", "C: /c/ -> /cc/", "D: /\\dd/ -> /\\ddd/"]);
});

test("F2: a regex that moved 50 lines, or to a renamed file, is still paired", async () => {
  const filler = "// a line that stays the same\n".repeat(50);
  const report = await compareFiles(
    { "validate.ts": "export const PHONE = /^\\d{10}$/;\n", "old/name.ts": `${filler}export const ZIP = /^\\d{5}$/;\n` },
    { "validate.ts": `${filler}export const PHONE = /^\\d{11}$/;\n`, "old/name.ts": null, "new/name.ts": `${filler}export const ZIP = /^\\d{6}$/;\n` },
  );
  expect(report.changes.map(brief).sort()).toEqual(["PHONE: /^\\d{10}$/ -> /^\\d{11}$/", "ZIP: /^\\d{5}$/ -> /^\\d{6}$/"]);
  const [phone, zip] = [report.changes.find(({ address }) => address === "PHONE")!, report.changes.find(({ address }) => address === "ZIP")!];
  expect([phone.before.line, phone.after.line, zip.before.file, zip.after.file]).toEqual([1, 51, "old/name.ts", "new/name.ts"]);
  expect([report.added, report.removed]).toEqual([[], []]);
});

test("F3: up to three examples per direction, with spaces and hidden characters visible", async () => {
  const { lost, gained } = await compare(/^[a-c]$/, /^[x-z\s]{1,9}$/);
  expect([lost.length, gained.length]).toEqual([3, 3]);
  const { stdout } = await cli(["regex", "^\\S*$", "^\\S*[ \\t\\u00a0]?$"], temporaryFolder());
  expect(stdout).toMatch(/Now matches: .*" "/);
  const hidden = await cli(["regex", "^a$", "^a[\\t\\u00a0\\u200b]?$"], temporaryFolder());
  expect(hidden.stdout).toContain(String.raw`Now matches: "a\t"`);
  const report = { base: "", head: "", labels: { regex: { lost: "Lost", gained: "Gained", quote: true } }, added: [], removed: [], unread: [] };
  const side = { file: "", line: 0, text: "" };
  const shown = text({ ...report, changes: [{ kind: "regex", address: "", before: side, after: side, certainty: "exact", lost: ["a ", "\u00a0\u200b\n", 'say "\\n"', "x".repeat(1200)], gained: [] }] });
  expect(shown).toContain(String.raw`Lost: "a ", "\u{a0}\u{200b}\n", "say \"\\n\"", "xxx`);
  expect(shown).toContain("(1,200 characters)");
});

describe("F4: an example that JavaScript does not confirm never reaches the report", () => {
  const [before, after] = [/^\d{5}$/, /^\d{5}(-\d{4})?$/];
  const faults: [string, Library][] = [
    ["mixes up two regexes", ((regex: RegExp) => RB(regex.source.includes("|") ? /^x$/ : /^y$/)) as Library],
    ["says that nothing differs", (() => RB(/^same$/)) as Library],
    ["matches too much", ((regex: RegExp) => RB(regex).or(/^wrong$/).or(regex.source.length > 60 ? /^more$/ : /^wrong$/)) as Library],
    ["matches too little", ((regex: RegExp) => RB(regex).without(/^12345$/).without(/^.{10}$/)) as Library],
  ];
  test.for(faults)("a library that %s", ([, library]) => {
    let result: ReturnType<typeof compareExactly> | undefined;
    try {
      result = compareExactly(before, after, library);
    } catch (error) {
      expect(error).toBeInstanceOf(NotExact);
    }
    // Either the fault is noticed, or what is left is true.
    for (const example of result?.lost ?? []) expect([before.test(example), after.test(example)]).toEqual([true, false]);
    for (const example of result?.gained ?? []) expect([before.test(example), after.test(example)]).toEqual([false, true]);
  });

  test("a wrong 'no difference' is noticed, although it has no example", () => {
    expect(() => compareExactly(/^a$/, /^ab?$/, (() => RB(/^c$/)) as Library)).toThrow("mistake in the comparison library");
    // This is what the library makes of these two when they are not rewritten first.
    expect(() => compareExactly(/a/, /^.*a/, (() => RB(/a/)) as Library)).toThrow("mistake in the comparison library");
  });
});

test.for([/^(.)\1$/, /\bfoo\b/, /^foo$/m, /^\p{L}$/u, /^[a--b]$/v, /^(?<x>a)\k<x>$/, /a$(?!b)/, /foo/y])("F5: %s is never marked exact", async (regex) => {
  const same = await compare(regex, new RegExp(`(?:${regex.source})`, regex.flags));
  expect(same.certainty).toBe("sampled");
  expect(same.because).toBeTruthy();
  expect(same.summary).toMatch(/^No difference found in [\d,]+ samples\.$/);
  expect((await compare(/^a$/, regex)).certainty).toBe("sampled");
});

test("F6: every result states its certainty, and only exact ones say that something is the same", async () => {
  const report = await compareFiles(
    { "a.js": 'const A = /^[ab]$/;\nconst B = /\\bb/;\nconst C = new RegExp("c");\nconst D = new RegExp(x);\n', ".github/workflows/a.yml": "on:\n  schedule:\n    - cron: 0 2 * * *\n" },
    { "a.js": 'const A = /^[ba]$/;\nconst B = /\\b[b]/;\nconst C = new RegExp("(");\nconst D = new RegExp(y);\n', ".github/workflows/a.yml": "on:\n  schedule:\n    - cron: 0 2 * * 0-6\n" },
  );
  expect(report.changes).toHaveLength(5);
  const blocks = text(report).split("\n\n").slice(0, 5);
  for (const block of [...blocks, ...markdown(report).split("####").slice(1)]) expect(block).toMatch(/Certainty: (exact|sampled \\?\(|not known)/);
  for (const { certainty, summary } of report.changes) if (certainty !== "exact") expect(summary).not.toMatch(/\b(same|identical)\b/i);
  const byName = Object.fromEntries(report.changes.map((change) => [change.address, change]));
  expect(byName.A).toMatchObject({ certainty: "exact", summary: "Matches exactly the same text." });
  expect(byName.B!.summary).toMatch(/^No difference found in [\d,]+ samples\.$/);
  expect(byName.C!.summary).toContain("The new regex is not valid. Invalid regular expression: /(/");
  expect(byName.D).toMatchObject({ certainty: "unknown", summary: "It is built from variables." });
  expect(byName.schedule).toMatchObject({ certainty: "exact", summary: "Runs at exactly the same times." });
});

test("F7: a regex that hangs is stopped after 2 seconds and reported", async () => {
  const start = performance.now();
  const { code, stdout } = await cli(["regex", "/^\\b(a+)+$/", "/^\\b(a+)+(?:)$/"], temporaryFolder());
  // Starting the program and making the samples come on top of the 2 seconds, and take much longer on a busy computer.
  // Without the stop, this would take longer than anyone can wait.
  expect(performance.now() - start).toBeLessThan(30_000);
  expect(code).toBe(0);
  // Both are equally slow, so either of them can be the one that is stopped.
  expect(stdout).toMatch(/Could not compare: The (old|new) regex was still busy after 1 second, with "a+/);
  expect(stdout).toContain("Certainty: not known");
  const { certainty, summary } = await compare(/^\b(?:a|a)*b$/, /^\b(?:a|a)*[b]$/, ["a".repeat(60)]);
  expect(certainty).toBe("unknown");
  expect(summary).toMatch(/^The (old|new) regex was still busy after 1 second, with a text of 60 characters/);
});

test("F7: differences that were found before a regex hangs are kept", async () => {
  const result = await compare(/^(?:a|a)*$/, /^(?:a|a)*b?$/, [`${"a".repeat(60)}c`]);
  expect(result.gained).toContain("b");
  expect(result.certainty).toBe("sampled");
  expect(result.notes!.join()).toMatch(/still busy after 1 second, with .*, so the samples stopped after/);
  // The exact comparison found nothing, but it was not checked with all samples.
  const equal = await compare(/^(a+)+$/, /^(a+)+(?:)$/, ["a", "aa", `${"a".repeat(60)}b`]);
  expect(equal).toMatchObject({ certainty: "sampled", because: "samples that did not finish" });
  expect(equal.summary).toBe("No difference found in 2 samples.");
});

test("F8: daily to Monday gives 28 → 4", async () => {
  const report = await compareFiles(
    { ".github/workflows/backup.yml": 'on:\n  schedule:\n    - cron: "0 2 * * *"\n', "k8s/job.yaml": "apiVersion: batch/v1\nkind: CronJob\nmetadata:\n  name: clean\nspec:\n  schedule: 0 2 * * *\n  timeZone: Europe/Berlin\n" },
    { ".github/workflows/backup.yml": 'on:\n  schedule:\n    - cron: "0 2 * * 1"\n', "k8s/job.yaml": "apiVersion: batch/v1\nkind: CronJob\nmetadata:\n  name: clean\nspec:\n  schedule: 0 2 * * mon\n  timeZone: Europe/Berlin\n" },
  );
  const [workflow, job] = [...report.changes].sort((a, b) => (a.after.file < b.after.file ? -1 : 1));
  expect([workflow!.address, workflow!.after.line, workflow!.certainty]).toEqual(["schedule", 3, "exact"]);
  expect(workflow!.summary).toContain("28 → 4 (UTC)");
  expect([job!.address, job!.after.line]).toEqual(["CronJob clean", 6]);
  expect(job!.summary).toContain("28 → 4 (Europe/Berlin)");
  expect((await cli(["cron", "0 2 * * *", "0 2 * * 1"], temporaryFolder())).stdout).toContain("28 → 4 (UTC)");
});

test("F9: a schedule with both day fields shows the warning", () => {
  const cron = (schedule: string) => ({ schedule, system: "github" as const });
  const { notes, summary } = compareCrons(cron("0 0 1 * *"), cron("0 0 1 * 1"), new Date("2026-12-25T10:00:00Z"));
  expect(notes!.join()).toContain("runs when either of them matches");
  expect(summary).toContain("1 → 5");
});

test("F10: it works without network access", async () => {
  const dir = repo({ "a.js": "const A = /a/;\n" }, { "a.js": "const A = /b/;\n" });
  const block = path.join(temporaryFolder(), "block.cjs");
  write(path.dirname(block), { "block.cjs": 'const fail = () => { throw new Error("network used"); };\nrequire("node:net").Socket.prototype.connect = fail;\nrequire("node:dns").lookup = fail;\nglobalThis.fetch = fail;\n' });
  const { code, stdout, stderr } = await cli(["--base", "main"], dir, { NODE_OPTIONS: `--require "${block.replaceAll("\\", "/")}"` });
  expect([code, stderr]).toEqual([0, ""]);
  expect(stdout).toContain('No longer matches: "a"');
});

// F11 is in github.test.ts.

test("F12: the sample IP range plugin works", async () => {
  const dir = repo({ "infra/net.yaml": "allowed:\n  - 10.0.0.0/8\n  - 192.168.1.0/24\n" }, { "infra/net.yaml": "allowed:\n  - 10.0.0.0/9\n  - 192.168.1.0/24\n" });
  const plugin = path.resolve(import.meta.dirname, "../examples/ip-range-plugin.mjs");
  const { code, stdout } = await cli(["--base", "main", "--plugin", plugin], dir);
  expect(code).toBe(0);
  expect(stdout).toContain("infra/net.yaml:2 > allowed\n  - 10.0.0.0/8\n  + 10.0.0.0/9");
  expect(stdout).toContain("No longer in the range: 10.128.0.0 to 10.255.255.255");
  const { default: loaded } = (await import(pathToFileURL(plugin).href)) as { default: { compare(a: string, b: string): Promise<{ gained: string[] }> } };
  expect((await loaded.compare("10.0.0.0/32", "10.0.0.0/31")).gained).toEqual(["10.0.0.1"]);
});

test("the use cases of the reviewer: a rejected address, a harmless rewrite and a missing group", async () => {
  const email = await compare(/^[^@\s]+@[^@\s]+$/, /^[\w.+-]+@[\w-]+\.[\w.]{2,}$/, ["root@localhost", "me@site.org"]);
  expect(email).toMatchObject({ certainty: "exact", gained: [], summary: "Stricter: everything that matches now also matched before." });
  // Text from the project's tests comes first.
  expect(email.lost[0]).toBe("root@localhost");
  expect(await compare(/^(?:a|b|c)$/, /^[a-c]$/)).toMatchObject({ certainty: "exact", lost: [], gained: [], summary: "Matches exactly the same text." });
  expect(await compare(/^a|b$/, /^(a|b)$/)).toMatchObject({ certainty: "exact", lost: ["aa", "ab", "bb"], gained: [] });
});

test("JSON output follows the schema, for a repo and for two values", async () => {
  const dir = repo({ "a.js": "const A = /a+/;\nconst B = /b/;\n", "b.js": "x(/c/);\n" }, { "a.js": "const A = /a/i;\n", "b.js": "x(/c/, /d/);\n", "c.js": "const = ;\n" });
  const schema = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../schema/report.schema.json"), "utf8")) as object;
  const validate = new Ajv({ strict: false }).compile(schema);
  for (const args of [["--base", "main"], ["regex", "a", "/b/i"], ["cron", "0 0 * * *", "0 1 * * *"]]) {
    const { stdout } = await cli([...args, "--format", "json"], dir);
    expect(validate(JSON.parse(stdout)), JSON.stringify(validate.errors)).toBe(true);
  }
  const report = await run(dir);
  expect(report.added.map(({ text }) => text)).toEqual(["/d/"]);
  expect(report.removed.map(({ text }) => text)).toEqual(["/b/"]);
  expect(report.unread).toEqual([{ file: "c.js", problem: expect.stringContaining("Unexpected token") as string }]);
});
