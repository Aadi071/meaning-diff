import { parse, type ParserPlugin } from "@babel/parser";
import type { SourceFile } from "../types.js";

export type Node = { type: string; start: number; end: number; loc: { start: { line: number } } } & Record<string, unknown>;

export function read({ path, text }: SourceFile): Node {
  const typed = /\.[cm]?ts$/.test(path);
  const plugins: ParserPlugin[] = ["decorators-legacy", ...((typed ? ["typescript"] : /\.tsx$/.test(path) ? ["typescript", "jsx"] : ["flow", "jsx"]) as ParserPlugin[])];
  const file = parse(text, {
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

export const isNode = (value: unknown): value is Node => typeof (value as Node | null)?.type === "string";

/** Parts of a node that are not code. */
const OTHER = new Set(["loc", "extra", "errors", "leadingComments", "innerComments", "trailingComments"]);

/** This runs for every piece of code, so it has to be fast. */
export function children(node: Node): Node[] {
  const found: Node[] = [];
  for (const key in node) {
    const value = node[key];
    if (typeof value !== "object" || value === null || OTHER.has(key)) continue;
    if (!Array.isArray(value)) isNode(value) && found.push(value);
    else for (const one of value) if (isNode(one)) found.push(one);
  }
  return found;
}

/** A name or a chain of names, such as `exports.PHONE`. */
export function nameOf(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === "Identifier") return node.name as string;
  if (node.type === "PrivateName") return `#${nameOf(node.id)}`;
  if (node.type === "StringLiteral" || node.type === "NumericLiteral") return String(node.value);
  if (node.type === "ThisExpression") return "this";
  if (node.type !== "MemberExpression" || (node.computed && !/Literal$/.test((node.property as Node).type))) return undefined;
  const [object, property] = [nameOf(node.object), nameOf(node.property)];
  return object && property && `${object}.${property}`;
}

/** The meaning of a piece of code, without its layout. Two pieces that only differ in line breaks or quotes are equal. */
export const shapeOf = (node: Node): string => JSON.stringify(node, (key, value: unknown) => (key === "start" || key === "end" || OTHER.has(key) ? undefined : value));
