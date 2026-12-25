import { parse as parseCode, type ParserPlugin } from "@babel/parser";
import type { Comparison, Context, Found, MeaningPlugin, SourceFile } from "../types.js";
import { compareRegexes } from "./compare.js";
import { show, type Regex } from "./syntax.js";

/** Code that builds a regex from variables. Its value is not known without running it. */
export interface Built {
  code: string;
}

type Node = { type: string; start: number; loc: { start: { line: number } } } & Record<string, unknown>;

function read({ path, text }: SourceFile): Node {
  const typed = /\.[cm]?ts$/.test(path);
  const plugins: ParserPlugin[] = ["decorators-legacy", ...((typed ? ["typescript"] : /\.tsx$/.test(path) ? ["typescript", "jsx"] : ["flow", "jsx"]) as ParserPlugin[])];
  const file = parseCode(text, {
    sourceType: "unambiguous",
    plugins,
    errorRecovery: true,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    allowSuperOutsideMethod: true,
    allowUndeclaredExports: true,
  });
  return file.program as unknown as Node;
}

const isNode = (value: unknown): value is Node => typeof (value as Node | null)?.type === "string";

function children(node: Node): Node[] {
  return Object.entries(node).flatMap(([key, value]) => (/^(loc|extra|errors|.*[cC]omments)$/.test(key) ? [] : [value].flat().filter(isNode)));
}

/** A name or a chain of names, such as `exports.PHONE`. */
function nameOf(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === "Identifier") return node.name as string;
  if (node.type === "PrivateName") return `#${nameOf(node.id)}`;
  if (node.type === "StringLiteral" || node.type === "NumericLiteral") return String(node.value);
  if (node.type === "ThisExpression") return "this";
  if (node.type !== "MemberExpression" || (node.computed && !/Literal$/.test((node.property as Node).type))) return undefined;
  const [object, property] = [nameOf(node.object), nameOf(node.property)];
  return object && property && `${object}.${property}`;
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

/** The regex that `new RegExp(...)` makes, when that is clear from the code. */
function constructed([pattern, options]: Node[]): Regex | undefined {
  const flags = options ? plainText(options) : "";
  if (pattern?.type === "RegExpLiteral") return flags === undefined ? undefined : { source: pattern.pattern as string, flags: options ? flags : (pattern.flags as string) };
  const source = plainText(pattern);
  return source === undefined || flags === undefined ? undefined : { source, flags };
}

export function findRegexes(file: SourceFile): Found<Regex | Built>[] {
  const found: Found<Regex | Built>[] = [];
  const visit = (node: Node, names: string[]): void => {
    const name = named(node);
    // In `{ a = /x/ }`, two parts of the code have the name `a`.
    const inside = name && name !== names.at(-1) ? [...names, name] : names;
    const add = (value: Regex | Built, text: string): void => {
      found.push({ address: inside.join("."), line: node.loc.start.line, text, value });
    };
    if (node.type === "RegExpLiteral") {
      const regex = { source: node.pattern as string, flags: node.flags as string };
      return add(regex, show(regex));
    }
    if ((node.type === "NewExpression" || node.type === "CallExpression") && nameOf(node.callee) === "RegExp" && (node.arguments as Node[]).length) {
      const regex = constructed(node.arguments as Node[]);
      if (regex) return add(regex, show(regex));
      const code = file.text.slice(node.start, node.end as number).replace(/\s+/g, " ");
      add({ code }, code);
    }
    for (const child of children(node)) visit(child, inside);
  };
  visit(read(file), []);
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
  find: findRegexes,
  compare,
};
