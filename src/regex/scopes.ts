import { children, isNode, nameOf, type Node } from "./code.js";

/** What a name stands for. Without `init` and `from`, its value is only known when the code runs. */
export interface Binding {
  name: string;
  /** The code of its value, and the scope that this code is in. */
  init?: Node;
  scope: Scope;
  /** For `const { a } = init`, the name `a`. */
  part?: string;
  /** Where an import comes from. The name is "default" or "*" for the two other kinds of import. */
  from?: { path: string; name: string };
  /** For `var`, the place in the code from where it has its value. Before that, it is undefined. */
  after?: number;
  /** False when the code gives it another value later. */
  fixed: boolean;
  /** False when the code may change what is inside, such as with `list.push()`. */
  readOnly: boolean;
}

export interface Scope {
  names: Map<string, Binding>;
  parent?: Scope;
  /** `var` belongs to the closest one of these. */
  outer: boolean;
}

export interface Scopes {
  /** The scope that a piece of code opens. */
  of: Map<Node, Scope>;
  top: Scope;
}

const FUNCTION = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod|ClassPrivateMethod|StaticBlock|TSModuleBlock|Program)$/;
const BLOCK = /^(BlockStatement|For(In|Of)?Statement|SwitchStatement|CatchClause|Class(Declaration|Expression))$/;
/** Wrappers that do not change the value. */
export const WRAPPER = /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|TSTypeAssertion|TypeCastExpression|ParenthesizedExpression)$/;
/** Methods that leave a list as it is, and do not hand it to other code. */
const READING = new Set(["join", "includes", "indexOf", "lastIndexOf", "slice", "concat", "at", "keys", "values", "entries", "toString", "map", "filter", "some", "every", "find", "findIndex", "forEach", "flatMap", "reduce", "hasOwnProperty"]);
/** What a CommonJS file exports as a whole. */
export const EXPORTS = /^(module\.)?exports$/;
const READING_CALL = /^(Set|Object\.(freeze|keys|values|entries)|Array\.(from|isArray)|JSON\.stringify)$/;

/** All names in a pattern, such as `a` and `b` in `{ a, x: [b = 1] }`. */
function namesIn(pattern: unknown): string[] {
  if (!isNode(pattern)) return [];
  if (pattern.type === "Identifier") return [pattern.name as string];
  if (pattern.type === "ObjectPattern") return (pattern.properties as Node[]).flatMap((part) => namesIn(part.type === "ObjectProperty" ? part.value : part));
  if (pattern.type === "ArrayPattern") return (pattern.elements as unknown[]).flatMap(namesIn);
  if (pattern.type === "AssignmentPattern") return namesIn(pattern.left);
  if (pattern.type === "RestElement") return namesIn(pattern.argument);
  if (pattern.type === "TSParameterProperty") return namesIn(pattern.parameter);
  return WRAPPER.test(pattern.type) ? namesIn(pattern.expression) : [];
}

/** Whether a name already has its value at this place in the code. */
export function hasValue({ after, scope }: Binding, { start }: Node, place?: Scope): boolean {
  if (after === undefined) return true;
  let at = place;
  while (at && at !== scope) at = at.parent;
  return start >= after && at === scope;
}

export function lookUp(name: string, scope?: Scope): Binding | undefined {
  for (let at = scope; at; at = at.parent) if (at.names.has(name)) return at.names.get(name);
  return undefined;
}

/** Find what every name in a file stands for, and whether that can change. */
export function scopesOf(program: Node): Scopes {
  const of = new Map<Node, Scope>();

  const declare = (scope: Scope, name: string, value: Pick<Binding, "init" | "part" | "from" | "after"> = {}, inside = scope): void => {
    // With two declarations of one name, the value depends on which one ran last.
    scope.names.set(name, scope.names.has(name) ? { name, scope, fixed: false, readOnly: false } : { name, scope: inside, fixed: true, readOnly: true, ...value });
  };

  const collect = (node: Node, around?: Scope, parent?: Node): void => {
    let scope = around!;
    if (FUNCTION.test(node.type) || BLOCK.test(node.type)) {
      scope = { names: new Map(), ...(around && { parent: around }), outer: FUNCTION.test(node.type) };
      of.set(node, scope);
    }
    switch (node.type) {
      case "VariableDeclaration": {
        let target = scope;
        if (node.kind === "var") while (!target.outer) target = target.parent!;
        // `if (x) var a = 1` and `case 1: var a = 1` may not run at all.
        const runs = /^(Program|BlockStatement|StaticBlock|TSModuleBlock|ForStatement|ExportNamedDeclaration)$/.test(parent?.type ?? "");
        for (const { id, init, end } of node.declarations as { id: Node; init?: Node | null; end: number }[]) {
          const after = node.kind === "var" ? { after: runs ? end : Infinity } : {};
          if (id.type === "Identifier") declare(target, id.name as string, init ? { init, ...after } : {}, scope);
          else if (id.type === "ObjectPattern" && init) {
            for (const part of id.properties as Node[]) {
              const simple = part.type === "ObjectProperty" && !part.computed && (part.value as Node).type === "Identifier";
              for (const name of namesIn(simple ? part.value : { ...id, properties: [part] })) declare(target, name, simple ? { init, part: nameOf(part.key)!, ...after } : {}, scope);
            }
          } else for (const name of namesIn(id)) declare(target, name);
        }
        break;
      }
      case "ImportDeclaration":
        for (const one of node.specifiers as Node[]) {
          const name = one.type === "ImportSpecifier" ? nameOf(one.imported)! : one.type === "ImportDefaultSpecifier" ? "default" : "*";
          declare(scope, nameOf(one.local)!, { from: { path: (node.source as Node).value as string, name } });
        }
        break;
      case "FunctionDeclaration":
      case "ClassDeclaration":
        if (node.id) declare(around!, nameOf(node.id)!);
        break;
      case "FunctionExpression":
      case "ClassExpression":
        if (node.id) declare(scope, nameOf(node.id)!);
        break;
      case "CatchClause":
        for (const name of namesIn(node.param)) declare(scope, name);
        break;
      default:
        // Such as enums and modules in TypeScript.
        if (/^(TS|Declare|Enum|Opaque)/.test(node.type) && isNode(node.id) && node.id.type === "Identifier") declare(scope, node.id.name as string);
    }
    if (Array.isArray(node.params) && FUNCTION.test(node.type)) for (const name of node.params.flatMap(namesIn)) declare(scope, name);
    for (const child of children(node)) collect(child, scope, node);
  };
  collect(program);

  const check = (node: Node, above: Node[], around?: Scope): void => {
    const scope = of.get(node) ?? around;
    const target = node.type === "AssignmentExpression" ? node.left : node.type === "UpdateExpression" ? node.argument : /^For(In|Of)Statement$/.test(node.type) ? node.left : undefined;
    for (const name of namesIn(target)) {
      const binding = lookUp(name, scope);
      if (binding) binding.fixed = false;
    }
    if (node.type === "Identifier" && !onlyReads(node, above)) {
      const binding = lookUp(node.name as string, scope);
      if (binding) binding.readOnly = false;
    }
    const next = [node, ...above];
    for (const child of children(node)) check(child, next, scope);
  };
  check(program, []);
  return { of, top: of.get(program)! };
}

/** In `list.forEach((item, i, all) => ...)`, the function can change the list through `all`. */
const getsList = (args: Node[]): boolean => args.some(({ params }) => Array.isArray(params) && (params.length > 2 || params.some((one: Node) => one.type === "RestElement")));

/**
 * Whether the code around a name leaves a list or an object as it is. What is not known to be harmless counts as a change.
 * Only lists and objects of texts and regexes are used, so reading an entry never gives access to something that can change.
 */
function onlyReads(name: Node, above: Node[]): boolean {
  const at = above.findIndex(({ type }) => !WRAPPER.test(type));
  const [parent, next, last] = above.slice(at);
  const node = at > 0 ? above[at - 1]! : name;
  switch (parent?.type) {
    case "MemberExpression":
    case "OptionalMemberExpression": {
      if (parent.object !== node) return true;
      const property = parent.property as Node;
      if (/CallExpression$/.test(next?.type ?? "") && next!.callee === parent) return READING.has((!parent.computed || property.type === "StringLiteral" ? nameOf(property) : undefined) ?? "") && !getsList(next!.arguments as Node[]);
      if (next?.type === "ObjectProperty") return last?.type !== "ObjectPattern";
      return !(/^(UpdateExpression|ArrayPattern|RestElement|AssignmentPattern)$/.test(next?.type ?? "") || next?.left === parent && /^(Assignment|For)/.test(next.type) || next?.operator === "delete");
    }
    case "VariableDeclarator":
      // `const { a } = list` reads it. `const other = list` is a second name for it, which may be used to change it.
      return parent.id === node || (parent.id as Node).type === "ObjectPattern";
    case "ObjectProperty":
      if (next?.type === "ObjectPattern" || (parent.key === node && !parent.shorthand)) return true;
      return last?.type === "ExportDefaultDeclaration" || (last?.type === "AssignmentExpression" && EXPORTS.test(nameOf(last.left) ?? ""));
    case "AssignmentExpression":
      return parent.left === node || /^(module\.)?exports\b/.test(nameOf(parent.left) ?? "");
    case "CallExpression":
    case "NewExpression":
      return parent.callee === node || READING_CALL.test(nameOf(parent.callee) ?? "");
    default:
      // For example in `return list`, where other code gets hold of it.
      return !/^(ReturnStatement|ArrowFunctionExpression|ArrayExpression|ConditionalExpression|LogicalExpression|SequenceExpression|AssignmentPattern|Class(Private)?Property|YieldExpression|AwaitExpression|JSX.*|OptionalCallExpression)$/.test(parent?.type ?? "");
  }
}
