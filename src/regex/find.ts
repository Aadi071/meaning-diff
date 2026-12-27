import type { Comparison, Context, Found, MeaningPlugin, SourceFile } from "../types.js";
import { children, isNode, nameOf, read, shapeOf, type Node } from "./code.js";
import { compareRegexes } from "./compare.js";
import { Constants, type ReadFile } from "./constants.js";
import type { Scope } from "./scopes.js";
import { show, type Regex } from "./syntax.js";

/** Code that builds a regex from variables. Its value is not known without running it. */
export interface Built {
  /** Equal when only the layout of the code differs. */
  code: string;
  /** What could be read about each constant in it. When this changes, the regex does too. */
  parts: Record<string, string>;
}

/** The name that a piece of code gives to what is inside it. */
function named(node: Node): string | undefined {
  if (node.type === "VariableDeclarator" || /^(Function|Class)(Declaration|Expression)$/.test(node.type)) return nameOf(node.id);
  if (/^(Object|Class|ClassPrivate|ClassAccessor)(Property|Method)$/.test(node.type)) return node.computed ? undefined : nameOf(node.key);
  if (/^Assignment(Expression|Pattern)$/.test(node.type)) return nameOf(node.left);
  return undefined;
}

/** Text that is written out in the code, without variables. */
function plainText(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === "StringLiteral") return node.value as string;
  const quasi = (node.type === "TaggedTemplateExpression" ? node.quasi : node) as Node;
  if (quasi.type === "TemplateLiteral" && !(quasi.expressions as Node[]).length) {
    const { raw, cooked } = (quasi.quasis as { value: { raw: string; cooked: string } }[])[0]!.value;
    if (quasi === node) return cooked;
    return nameOf(node.tag) === "String.raw" ? raw : undefined;
  }
  if (node.type !== "BinaryExpression" || node.operator !== "+") return undefined;
  const [left, right] = [plainText(node.left), plainText(node.right)];
  return left === undefined || right === undefined ? undefined : left + right;
}

/** An unchanged file is read twice in a row, with the old and with the new constants. */
let last: SourceFile & { program?: Node } = { path: "", text: "" };

export function findRegexes(file: SourceFile, readFile?: ReadFile): Found<Regex | Built>[] {
  const found: Found<Regex | Built>[] = [];
  if (!last.program || last.path !== file.path || last.text !== file.text) last = { ...file, program: read(file) };
  const program = last.program!;
  const constants = /\bRegExp\b/.test(file.text) ? new Constants({ path: file.path, program }, readFile) : undefined;
  const visit = (node: Node, names: string[], around?: Scope): void => {
    const name = named(node);
    const scope = constants?.scope(node, around);
    // In `{ a = /x/ }`, two parts of the code have the name `a`.
    const inside = name && name !== names.at(-1) ? [...names, name] : names;
    const add = (value: Regex | Built, text: string, notes: string[] = []): void => {
      found.push({ address: inside.join("."), line: node.loc.start.line, text, value, ...(notes.length && { notes }) });
    };
    if (node.type === "RegExpLiteral") {
      const regex = { source: node.pattern as string, flags: node.flags as string };
      return add(regex, show(regex));
    }
    if (constants && (node.type === "NewExpression" || node.type === "CallExpression") && nameOf(node.callee) === "RegExp" && (node.arguments as Node[]).length) {
      const regex = constants.regex(node, scope);
      const used = regex ? constants.named(node, scope) : [];
      if (regex) return add(regex, show(regex), used.length ? [`Built from ${used.join(", ")}.`] : []);
      const code = file.text.slice(node.start, node.end).replace(/\s*\n\s*/g, " ");
      add({ code: shapeOf(node), parts: constants.parts(node, scope) }, code);
    }
    for (const child of children(node)) visit(child, inside, scope);
  };
  visit(program, []);
  return found;
}

/** Text in a test file, which often has good examples for a regex. */
export function stringsIn(file: SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: Node): void => {
    if (/^Import|^Export(All|Named)/.test(node.type) && node.source) return;
    const text = node.type === "StringLiteral" || node.type === "TemplateLiteral" ? plainText(node) : undefined;
    if (text !== undefined) found.push(text);
    children(node).forEach(visit);
  };
  try {
    visit(read(file));
  } catch {
    // Only the examples are missing then.
  }
  return found;
}

async function compare(before: Regex | Built, after: Regex | Built, context?: Context): Promise<Comparison> {
  if ("code" in before || "code" in after) {
    const names = "code" in before && "code" in after && before.code === after.code ? Object.keys({ ...before.parts, ...after.parts }).filter((name) => before.parts[name] !== after.parts[name]) : [];
    if (names.length) return { certainty: "unknown", lost: [], gained: [], summary: `It is built from variables, and ${names.join(" and ")} changed.` };
    const side = !("code" in after) ? "The old regex is" : !("code" in before) ? "The new regex is" : "It is";
    return { certainty: "unknown", lost: [], gained: [], summary: `${side} built from variables.` };
  }
  let texts: string[] = [];
  if (context) {
    const file = context.file.replace(/^.*\/|\.\w+$/g, "");
    const name = context.address.replace(/^.*[.#]/, "");
    // Short or general names, such as "index", would bring in tests of other code.
    const words = [file, name].filter((word) => word.length > 3 && !/^(index|main|utils?|test|this|regex|pattern)$/i.test(word));
    if (words.length) texts = (await context.tests(words)).flatMap(stringsIn);
  }
  return compareRegexes(before, after, texts);
}

export const regex: MeaningPlugin<Regex | Built> = {
  kind: "regex",
  files: /(?<!\.min)\.[cm]?[jt]sx?$/,
  labels: { lost: "No longer matches", gained: "Now matches", quote: true },
  dependent: /\bRegExp\s*\(/,
  find: findRegexes,
  compare,
};
