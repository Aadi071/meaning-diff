import { describe, expect, test } from "vitest";
import { importedFiles, importersOf } from "../dist/imports.js";
import { findRegexes } from "../dist/regex/find.js";
import { brief, cli, compareFiles, git, repo, run, write } from "./fixture.js";

/** The last regex in `src/a.ts`, or "?" when it is not known. */
function last(code: string, others: Record<string, string> = {}, path = "src/a.ts"): string {
  const found = findRegexes({ path, text: code }, (file) => others[file]).at(-1)!;
  return "code" in (found.value as object) ? "?" : found.text;
}

describe("regexes built from constants", () => {
  test.each([
    ["a constant", "const a = 'x'; new RegExp(a)", "/x/"],
    ["a variable that never changes", "let a = 'x'; new RegExp(a)", "/x/"],
    ["one that is defined later", "const f = () => new RegExp(a); const a = 'x';", "/x/"],
    ["the closest one", "const a = 'x'; { const a = 'y'; new RegExp(a); }", "/y/"],
    ["numbers", "const n = 3; new RegExp(`x{${n}}` + (1 + 2))", "/x{3}3/"],
    ["String.raw", "const a = 'x'; new RegExp(String.raw`\\d+${a}`)", "/\\d+x/"],
    ["parts of another regex", "const a = /a\\/b/i; new RegExp(`(?:${a.source})+`, a.flags)", "/(?:a\\/b)+/i"],
    ["a slash and the order of flags", "const a = 'a/b'; new RegExp(a, 'ig')", "/a\\/b/gi"],
    ["another regex with new flags", "const a = /a/i; new RegExp(a, 'g')", "/a/g"],
    ["lists", "const a = ['a', 'b'] as const; const b = [...a, 'c']; new RegExp(b.join('|'))", "/a|b|c/"],
    ["a list that is also read", "const l = ['a', 'b']; if (l.includes(z)) for (const q of l) f(q); new RegExp(l.join('|'))", "/a|b/"],
    ["a frozen list", "const l = Object.freeze(['a', 'b']); new RegExp(l.join())", "/a,b/"],
    ["fields", "const o = { a: 'x', 'b-c': 'y' }; const { a } = o; new RegExp(a + o['b-c'])", "/xy/"],
  ])("known: %s", (_, code, regex) => expect(last(code)).toBe(regex));

  test.each([
    ["a new value later", "let a = 'x'; function f() { a = 'y'; } new RegExp(a)"],
    ["a new value in a pattern", "let a = 'x'; ({ a } = o); new RegExp(a)"],
    ["a loop", "for (const a of ['x']) new RegExp(a)"],
    ["an input with the same name", "const a = 'x'; (a) => new RegExp(a)"],
    ["an input with a default", "function f(a = 'x') { return new RegExp(a); }"],
    ["an unknown one that is closer", "const a = 'x'; { const a = g(); new RegExp(a); }"],
    ["two definitions", "var a = 'x'; var a = 'y'; new RegExp(a)"],
    ["a condition", "const a = c ? 'x' : 'y'; new RegExp(a)"],
    ["a longer list", "const l = ['a']; l.push('b'); new RegExp(l.join('|'))"],
    ["another entry in a list", "const l = ['a']; l[0] = 'b'; new RegExp(l.join('|'))"],
    ["a list that other code gets", "const l = ['a']; change(l); new RegExp(l.join('|'))"],
    ["a list with a second name", "const l = ['a']; const m = l; m.push('b'); new RegExp(l.join('|'))"],
    ["a list that a function can change", "const l = ['a']; l.forEach((v, i, all) => { all[i] = 'b'; }); new RegExp(l.join('|'))"],
    ["a var that has no value yet", "f(new RegExp(a)); var a = 'x';"],
    ["a var that may not be set", "if (c) { var a = 'x'; } new RegExp(a)"],
    ["a var in a case that may not run", "switch (c) { case 1: var a = 'x'; break; case 2: new RegExp(a); }"],
    ["an object that needs itself", "const o = { a: o.a, b: o.a + 'x' }; new RegExp(o.a + o.b)"],
    ["a new field", "const o = { a: 'x' }; Object.assign(o, { a: 'y' }); new RegExp(o.a)"],
    ["fields from another object", "const o = { a: 'x', ...p }; new RegExp(o.a)"],
    ["something that needs itself", "const a = b + 'x', b = a + 'y'; new RegExp(a)"],
    ["a RegExp of the project", "import RegExp from './regexp'; new RegExp('a')"],
    ["a text that grows without end", `const b0 = 'xxxxxxxxxx'; ${Array.from({ length: 60 }, (_, i) => `const b${i + 1} = b${i} + b${i};`).join(" ")} new RegExp(b60)`],
  ])("not known: %s", (_, code) => expect(last(code)).toBe("?"));

  test("imports are followed", () => {
    const use = "import { a } from './b'; new RegExp(a)";
    expect(last(use, { "src/b.ts": "const c = 'y'; export const a = c + 'x';" })).toBe("/yx/");
    expect(last(use, { "src/b/index.js": "export { b as a } from '../c.js';", "src/c.ts": "export const b = 'x';" })).toBe("/x/");
    expect(last(use, { "src/b.ts": "export * from './c'; export * from './d';", "src/c.ts": "export const a = 'x';", "src/d.ts": "export const b = 'y';" })).toBe("/x/");
    expect(last("import a, * as b from './b'; new RegExp(a + b.c)", { "src/b.ts": "export default 'x'; export const c = 'y';" })).toBe("/xy/");
    expect(last("const { a } = require('./b'), b = require('./b'); new RegExp(a + b.c)", { "src/b.js": "var c = 'y'; exports = module.exports = { a: 'x', c };" }, "src/a.js")).toBe("/xy/");
    expect(last("const a = require('./b'); new RegExp(a)", { "src/b.js": "module.exports = 'x';" }, "src/a.js")).toBe("/x/");
  });

  test("an import has no value when it is not certain", () => {
    const use = "import { a } from './b'; new RegExp(a)";
    expect(last(use)).toBe("?");
    expect(last("import { a } from 'package'; new RegExp(a)")).toBe("?");
    expect(last("import { a } from '../../b'; new RegExp(a)", { "../b.ts": "export const a = 'x';" })).toBe("?");
    expect(last(use, { "src/b.ts": "export let a = 'x'; export const set = (v) => { a = v; };" })).toBe("?");
    expect(last(use, { "src/b.ts": "export const = ;" })).toBe("?");
    expect(last(use, { "src/b.ts": "export * from './c'; export * from './d';", "src/c.ts": "export const a = 'x';", "src/d.ts": "export const a = 'y';" })).toBe("?");
    expect(last(use, { "src/b.ts": "export { a } from './c';", "src/c.ts": "export { a } from './b';" })).toBe("?");
    expect(last("import { l } from './b'; l.push('b'); new RegExp(l.join('|'))", { "src/b.ts": "export const l = ['a'];" })).toBe("?");
    expect(last("const { a } = require('./b'); new RegExp(a)", { "src/b.js": "exports.a = 'x'; if (z) exports.a = 'y';" }, "src/a.js")).toBe("?");
  });

  test("the same regex, written in another way, is not a change", async () => {
    const { changes, added, removed } = await compareFiles(
      { "a.ts": "const NAME = 'a/b';\nexport const RE = /^a\\/b$/i;\nexport const f = (x) => new RegExp('a' + x, 'g');" },
      { "a.ts": "const NAME = 'a/b';\nexport const RE = new RegExp(`^${NAME}$`, 'i');\nexport const f = (x) =>\n  new RegExp(\n    \"a\" + x,\n    'g',\n  );" },
    );
    expect([changes, added, removed]).toEqual([[], [], []]);
  });

  test("spaces in a text are not layout", async () => {
    const { changes } = await compareFiles({ "a.ts": "const f = (x) => new RegExp('a  ' + x);" }, { "a.ts": "const f = (x) => new RegExp('a ' + x);" });
    expect(changes.map(brief)).toEqual(["f: new RegExp('a  ' + x) -> new RegExp('a ' + x)"]);
  });

  test("a changed constant is noticed when the rest is not known", async () => {
    const code = (tags: string, other: string): string => `const TAGS = ${tags};\nconst o = { a: 'x', b: ${other} };\nexport const f = (x) => new RegExp(TAGS.join('|') + o.a + x);`;
    const { changes } = await compareFiles({ "a.ts": code("['a']", "1"), "b.ts": code("['a']", "1") }, { "a.ts": code("['a', 'b']", "1"), "b.ts": code("['a']", "2") });
    expect(changes.map(({ after, certainty, summary }) => [after.file, certainty, summary])).toEqual([["a.ts", "unknown", "It is built from variables, and TAGS changed."]]);
  });
});

describe("a constant in another file", () => {
  const before = {
    "src/tags.ts": "export const TAGS = ['div', 'p'];\nexport const OTHER = 1;",
    "src/index.ts": "export * from './tags.js';",
    "src/html.ts": "import { TAGS } from './index';\n\nexport const OPEN = new RegExp(`^<(?:${TAGS.join('|')})>$`);",
    "src/other.ts": "import { OTHER } from './index';\nexport const f = (x) => new RegExp(x + OTHER.toFixed());\nexport const RE = /a/;",
  };
  const changed = { "src/tags.ts": "export const TAGS = ['div', 'pre'];\nexport const OTHER = 1;" };

  test("a regex in an unchanged file is compared", async () => {
    const { changes, added, removed, unread } = await compareFiles(before, changed);
    expect(changes.map(({ after, address, certainty, lost, gained, notes }) => ({ place: `${after.file}:${after.line} ${address}`, certainty, lost, gained, notes }))).toEqual([
      { place: "src/html.ts:3 OPEN", certainty: "exact", lost: ["<p>"], gained: ["<pre>"], notes: ["Built from TAGS in src/index.ts."] },
    ]);
    expect([added, removed, unread]).toEqual([[], [], []]);
  });

  test("also with a named commit, and with changes that are not committed", async () => {
    const dir = repo(before, changed);
    const lists = [await run(dir, { head: "change" })];
    git(dir, "checkout", "--quiet", "main");
    write(dir, changed);
    lists.push(await run(dir));
    expect(lists.map(({ changes }) => changes.map(brief))).toEqual(Array(2).fill(["OPEN: /^<(?:div|p)>$/ -> /^<(?:div|pre)>$/"]));
  });

  test("the settings of the user do not get in the way", async () => {
    const dir = repo(before, changed);
    for (const [name, value] of [["grep.lineNumber", "true"], ["grep.column", "true"], ["color.ui", "always"], ["grep.patternType", "perl"]]) git(dir, "config", name!, value!);
    expect((await run(dir)).changes).toHaveLength(1);
  });

  test("the command shows it", async () => {
    const { stdout, code } = await cli(["--base", "main"], repo(before, changed));
    expect(code).toBe(0);
    expect(stdout).toContain("src/html.ts:3 > OPEN");
    expect(stdout).toContain("Note: Built from TAGS in src/index.ts.");
  });

  test("importers are found through other files, also in a circle", () => {
    const imports = [["a.ts", "./b"], ["b.ts", "./c.js"], ["c.ts", "./a"], ["d/x.ts", "../b"], ["e.ts", "b"], ["f.ts", "./g"]].map(([file, wanted]) => ({ file: file!, wanted: wanted! }));
    expect([...importersOf(["c.ts"], imports)].sort()).toEqual(["a.ts", "b.ts", "c.ts", "d/x.ts"]);
    expect(importedFiles("a/b.ts", "../../x")).toEqual([]);
    expect(importedFiles("a/b.ts", "./c.js")).toContain("a/c.ts");
  });
});
