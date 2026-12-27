import { importedFiles } from "../imports.js";
import { children, isNode, nameOf, read, type Node } from "./code.js";
import { EXPORTS, hasValue, lookUp, scopesOf, WRAPPER, type Binding, type Scope, type Scopes } from "./scopes.js";
import type { Regex } from "./syntax.js";

/** Gives the text of another file in the same version of the repo. */
export type ReadFile = (path: string) => string | undefined;

type Simple = string | number | { regex: Regex };
interface Module {
  path: string;
  program: Node;
  scopes: Scopes;
}
type Value = Simple | { list: Simple[] } | { fields: Map<string, Simple> } | { module: Module };

interface Known {
  modules: Map<string, Module | undefined>;
  values: Map<Binding, Value | undefined>;
}
/** Many files import the same ones. Each is read once per version of the repo, which has its own `readFile`. */
const known = new WeakMap<ReadFile, Known>();

/** Texts in code can double with every constant. Nobody writes a regex as long as this. */
const LONGEST = 50_000;

const isText = (value?: Value): value is string | number => typeof value === "string" || typeof value === "number";
const isSimple = (value?: Value): value is Simple => isText(value) || (value !== undefined && "regex" in (value as object));
/** `TAGS` for `TAGS.inline` */
const firstName = (node: Node): string | undefined => nameOf(node)?.split(".")[0];
const short = (text: string): string | undefined => (text.length > LONGEST ? undefined : text);

/**
 * Works out constants by reading the code. Nothing from the project is run.
 * What is not certain has no value: a wrong one would lead to a wrong result about the regex.
 */
export class Constants {
  readonly #file: Module;
  readonly #read: ReadFile;
  readonly #modules: Known["modules"];
  readonly #values: Known["values"];

  constructor(file: { path: string; program: Node }, readFile: ReadFile = () => undefined) {
    this.#file = { ...file, scopes: scopesOf(file.program) };
    this.#read = readFile;
    if (!known.has(readFile)) known.set(readFile, { modules: new Map(), values: new Map() });
    ({ modules: this.#modules, values: this.#values } = known.get(readFile)!);
    this.#modules.set(file.path, this.#file);
  }

  /** The scope that is valid inside a piece of code. */
  scope(node: Node, around?: Scope): Scope | undefined {
    return this.#file.scopes.of.get(node) ?? around;
  }

  /** The regex that `new RegExp(...)` makes, when that is clear from the code. */
  regex(call: Node, scope?: Scope): Regex | undefined {
    const regex = this.#regex(call, scope, this.#file);
    try {
      if (!regex) return undefined;
      // JavaScript writes `/` as `\/`. Then `new RegExp("a/b")` is equal to `/a\/b/`.
      const { source, flags } = new RegExp(regex.source, regex.flags);
      return { source, flags };
    } catch {
      return regex;
    }
  }

  /**
   * What can be read about each constant in a call that has no value as a whole, such as `new RegExp(TAGS + x)`.
   * With it, a change of `TAGS` is noticed although the regex is not known.
   */
  parts(call: Node, scope?: Scope): Record<string, string> {
    const found = new Map<string, unknown[]>();
    const seen = new Set<Binding | Node>();
    const visit = (node: Node, around: Scope | undefined, file: Module, name?: string): void => {
      const inside = file.scopes.of.get(node) ?? around;
      const isName = node.type === "Identifier";
      const value = isName || name || node.type === "MemberExpression" ? this.#value(node, inside, file) : undefined;
      const binding = isName ? lookUp(node.name as string, inside) : undefined;
      const add = (content: unknown): void => {
        const key = name ?? firstName(node);
        // Without a name, it is in the call itself.
        if (key) found.set(key, [...(found.get(key) ?? []), content]);
      };
      if (isSimple(value) || (value && "list" in value)) return add(value);
      if (isName) {
        if (name) add({ name: node.name });
        if (!binding?.init || seen.has(binding) || /Function|^Class|^ObjectExpression$/.test(binding.init.type)) return;
        seen.add(binding);
        return visit(binding.init, binding.scope, file, name ?? binding.name);
      }
      if (node.type === "MemberExpression" && !node.computed) {
        const object = isNode(node.object) && node.object.type === "Identifier" ? lookUp(node.object.name as string, inside) : undefined;
        const field = object?.init && this.#field(object.init, nameOf(node.property) ?? "");
        // Only this field counts. The others have nothing to do with the regex.
        if (field) {
          if (seen.has(field)) return;
          seen.add(field);
          return visit(field, object.scope, file, name ?? object.name);
        }
        return visit(node.object as Node, inside, file, name);
      }
      for (const child of children(node)) if (node.type !== "ObjectProperty" || node.computed || child !== node.key) visit(child, inside, file, name);
    };
    for (const argument of call.arguments as Node[]) visit(argument, scope, this.#file);
    return Object.fromEntries([...found].map(([name, contents]) => [name, JSON.stringify(contents)]));
  }

  /** The constants that are named in a piece of code, with their file when it is another one. */
  named(node: Node, scope?: Scope): string[] {
    const found = new Set<string>();
    const visit = (part: Node): void => {
      if (part.type === "Identifier") {
        const binding = lookUp(part.name as string, scope);
        if (binding) found.add(binding.name + this.#origin(binding));
      }
      const skipped = /MemberExpression$|^ObjectProperty$/.test(part.type) && !part.computed ? (part.property ?? part.key) : undefined;
      for (const child of children(part)) if (child !== skipped) visit(child);
    };
    for (const argument of node.arguments as Node[]) visit(argument);
    return [...found];
  }

  #origin({ from, init }: Binding): string {
    const wanted = from?.path ?? (isNode(init) && nameOf(init.callee) === "require" ? ((init.arguments as Node[])[0]?.value as string | undefined) : undefined);
    const file = wanted === undefined ? undefined : this.#module(wanted, this.#file);
    return file ? ` in ${file.path}` : "";
  }

  #regex({ arguments: list }: Node, scope: Scope | undefined, file: Module): Regex | undefined {
    const [pattern, options] = list as Node[];
    if (!pattern || lookUp("RegExp", scope)) return undefined;
    const [value, flags] = [this.#value(pattern, scope, file), options ? this.#value(options, scope, file) : undefined];
    if (options && typeof flags !== "string") return undefined;
    if (isText(value)) return { source: String(value), flags: (flags as string | undefined) ?? "" };
    return value && "regex" in value ? { source: value.regex.source, flags: (flags as string | undefined) ?? value.regex.flags } : undefined;
  }

  #value(node: Node, scope: Scope | undefined, file: Module): Value | undefined {
    const value = (part: unknown): Value | undefined => (isNode(part) ? this.#value(part, scope, file) : undefined);
    if (WRAPPER.test(node.type)) return value(node.expression);
    switch (node.type) {
      case "StringLiteral":
      case "NumericLiteral":
        return node.value as string | number;
      case "RegExpLiteral":
        return { regex: { source: node.pattern as string, flags: node.flags as string } };
      case "TemplateLiteral":
        return this.#template(node, "cooked", value);
      case "TaggedTemplateExpression":
        return nameOf(node.tag) === "String.raw" && !lookUp("String", scope) ? this.#template(node.quasi as Node, "raw", value) : undefined;
      case "BinaryExpression": {
        if (node.operator !== "+") return undefined;
        const [left, right] = [value(node.left), value(node.right)];
        if (!isText(left) || !isText(right)) return undefined;
        return typeof left === "number" && typeof right === "number" ? left + right : short(`${left}${right}`);
      }
      case "ArrayExpression": {
        const list = (node.elements as unknown[]).map((element) => {
          const spread = isNode(element) && element.type === "SpreadElement" ? value(element.argument) : undefined;
          if (spread) return typeof spread === "object" && "list" in spread ? spread.list : [undefined];
          return [value(element)];
        });
        return list.flat().every(isSimple) ? { list: list.flat() as Simple[] } : undefined;
      }
      case "ObjectExpression": {
        const fields = new Map<string, Simple>();
        for (const field of node.properties as Node[]) {
          const name = field.computed ? undefined : nameOf(field.key);
          // `...other` or `[name]` could replace any of the fields.
          if (name === undefined) return undefined;
          const content = field.type === "ObjectProperty" ? value(field.value) : undefined;
          if (isSimple(content)) fields.set(name, content);
          else fields.delete(name);
        }
        return { fields };
      }
      case "NewExpression":
      case "CallExpression":
        return this.#call(node, scope, file, value);
      case "MemberExpression":
        return this.#member(value(node.object), node.computed ? value(node.property) : nameOf(node.property));
      case "Identifier": {
        const binding = lookUp(node.name as string, scope);
        return binding && hasValue(binding, node, scope) ? this.#constant(binding, file) : undefined;
      }
      default:
        return undefined;
    }
  }

  #template(node: Node, kind: "raw" | "cooked", value: (part: unknown) => Value | undefined): string | undefined {
    const parts = (node.quasis as { value: Record<string, string> }[]).map((quasi) => quasi.value[kind]);
    const values = (node.expressions as Node[]).map(value);
    if (!values.every(isText)) return undefined;
    return short(parts.map((part, i) => `${part}${values[i] ?? ""}`).join(""));
  }

  #call(node: Node, scope: Scope | undefined, file: Module, value: (part: unknown) => Value | undefined): Value | undefined {
    const [name, list] = [nameOf(node.callee), node.arguments as Node[]];
    if (name === "RegExp") {
      const regex = this.#regex(node, scope, file);
      return regex && { regex };
    }
    if (node.type === "NewExpression") return undefined;
    if (name === "require" && list[0]?.type === "StringLiteral" && !lookUp("require", scope)) {
      const module = this.#module(list[0].value as string, file);
      return module && this.#exports(module);
    }
    if (name === "Object.freeze" && !lookUp("Object", scope)) return value(list[0]);
    const callee = node.callee as Node;
    if (callee.type !== "MemberExpression" || callee.computed || nameOf(callee.property) !== "join") return undefined;
    const [items, separator] = [value(callee.object), list.length ? value(list[0]) : ","];
    if (typeof items !== "object" || !("list" in items) || !items.list.every(isText) || typeof separator !== "string") return undefined;
    return short(items.list.join(separator));
  }

  #member(object: Value | undefined, name: Value | undefined): Value | undefined {
    if (typeof object !== "object" || !isText(name)) return undefined;
    if ("module" in object) return this.#exported(object.module, String(name), new Set());
    if ("fields" in object) return object.fields.get(String(name));
    if ("list" in object) return typeof name === "number" ? object.list[name] : undefined;
    if (name === "flags") return [...object.regex.flags].sort().join("");
    try {
      // JavaScript writes some characters in another way here, such as `/` as `\/`.
      return name === "source" ? new RegExp(object.regex.source, object.regex.flags).source : undefined;
    } catch {
      return undefined;
    }
  }

  #constant(binding: Binding | undefined, file: Module): Value | undefined {
    if (!binding?.fixed) return undefined;
    if (this.#values.has(binding)) return this.#values.get(binding);
    // A constant that needs itself has no value.
    this.#values.set(binding, undefined);
    let value: Value | undefined;
    if (binding.from) {
      const module = this.#module(binding.from.path, file);
      if (module) value = binding.from.name === "*" ? { module } : this.#exported(module, binding.from.name, new Set());
    } else if (binding.init) {
      value = this.#value(binding.init, binding.scope, file);
      if (binding.part !== undefined) value = this.#member(value, binding.part);
    }
    if (!isSimple(value) && !binding.readOnly) value = undefined;
    this.#values.set(binding, value);
    return value;
  }

  /** The file that an import stands for. Packages are not looked up. */
  #module(wanted: string, { path: from }: Module): Module | undefined {
    for (const name of importedFiles(from, wanted)) {
      if (!this.#modules.has(name)) {
        const text = this.#read(name);
        if (text === undefined) continue;
        let module: Module | undefined;
        try {
          const program = read({ path: name, text });
          module = { path: name, program, scopes: scopesOf(program) };
        } catch {
          // Its constants are not known then.
        }
        this.#modules.set(name, module);
      }
      return this.#modules.get(name);
    }
    return undefined;
  }

  /** What `require` gives: the one thing that the file exports, or the file with all its exports. */
  #exports(module: Module): Value | undefined {
    const whole = this.#assigned(module).filter(({ name }) => EXPORTS.test(name));
    if (!whole.length || (whole.length === 1 && whole[0]!.value.type === "ObjectExpression")) return { module };
    return whole.length === 1 ? this.#kept(whole[0]!.value, module) : undefined;
  }

  /** All `exports.a = ...` and `module.exports = ...` in a file, wherever they are. */
  #assigned({ program }: Module): { name: string; value: Node }[] {
    const found: { name: string; value: Node }[] = [];
    const visit = (node: Node): void => {
      const name = node.type === "AssignmentExpression" ? nameOf(node.left) : undefined;
      // In `exports = module.exports = a`, the last one has the value.
      if (name && /^(module\.)?exports\b/.test(name) && (node.right as Node).type !== "AssignmentExpression") found.push({ name, value: node.right as Node });
      children(node).forEach(visit);
    };
    visit(program);
    return found;
  }

  #exported(module: Module, name: string, seen: Set<string>): Value | undefined {
    const step = `${module.path}\0${name}`;
    if (seen.has(step)) return undefined;
    seen.add(step);
    const { program, scopes } = module;
    const others: Module[] = [];
    let modern = false;
    for (const node of program.body as Node[]) {
      if (!node.type.startsWith("Export")) continue;
      modern = true;
      const from = isNode(node.source) ? this.#module(node.source.value as string, module) : undefined;
      if (node.type === "ExportAllDeclaration" && from) others.push(from);
      if (node.type === "ExportDefaultDeclaration" && name === "default") return this.#kept(node.declaration as Node, module);
      if (node.type !== "ExportNamedDeclaration") continue;
      for (const one of (node.specifiers as Node[] | undefined) ?? []) {
        if (nameOf(one.exported) !== name) continue;
        if (one.type === "ExportNamespaceSpecifier") return from && { module: from };
        if (node.source) return from && this.#exported(from, nameOf(one.local)!, seen);
        return this.#constant(scopes.top.names.get(nameOf(one.local)!), module);
      }
      const declared = isNode(node.declaration) && node.declaration.type === "VariableDeclaration" ? (node.declaration.declarations as Node[]) : [];
      if (declared.some(({ id }) => nameOf(id) === name)) return this.#constant(scopes.top.names.get(name), module);
    }
    if (modern) {
      // Two files that export the same name cancel each other out.
      const values = others.map((other) => this.#exported(other, name, seen)).filter((value) => value !== undefined);
      return name !== "default" && values.length === 1 ? values[0] : undefined;
    }
    const assigned = this.#assigned(module);
    const whole = assigned.filter((one) => EXPORTS.test(one.name));
    if (name === "default") return this.#exports(module);
    const single = assigned.filter((one) => one.name.replace(/^module\./, "") === `exports.${name}`);
    if (whole.length + single.length !== 1) return undefined;
    const value = single[0]?.value ?? this.#field(whole[0]!.value, name);
    return value && this.#kept(value, module);
  }

  /** The code for one field of `{ a: 1, b }`. */
  #field(object: Node, name: string): Node | undefined {
    if (object.type !== "ObjectExpression") return undefined;
    const fields = object.properties as Node[];
    if (fields.some((field) => field.type !== "ObjectProperty" || field.computed)) return undefined;
    return fields.findLast((field) => nameOf(field.key) === name)?.value as Node | undefined;
  }

  #kept(node: Node, module: Module): Value | undefined {
    return this.#value(node, module.scopes.top, module);
  }
}
