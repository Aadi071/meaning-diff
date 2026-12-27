/** Makes small programs that define, change, copy and shadow constants, and build regexes from them with `rec(new RegExp(...))`. */
export function randomCode(random: () => number): string {
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
  const [name, list, object] = [() => pick(["a", "b", "c"]), () => pick(["l", "m"]), () => pick(["o", "p"])];
  const plain = (): string => pick(["'x'", '"y/"', "`z`", "/r/g.source", "String.raw`\\d`", "2"]);
  const text = (): string => pick([plain, name, name, () => `${text()} + ${text()}`, () => `\`k\${${name()}}\``, () => `${list()}.join('|')`, () => `${object()}.a`, () => `${list()}[0]`, () => `(q ? ${plain()} : ${name()})`])();
  const items = (): string => pick([() => `[${plain()}, ${text()}]`, () => `[...${list()}, ${plain()}]`, list, () => `Object.freeze([${plain()}])`, () => `${list()}.map((v) => v + 'n')`])();
  const fields = (): string => pick([() => `{ a: ${text()}, b: 1 }`, () => `{ a: 'i', ...${object()} }`, () => "{ a: 'i', ['a']: 'j' }", object, () => "{ get a() { return 'g'; } }"])();
  const change = (): string =>
    pick([
      () => `${name()} = ${text()};`,
      () => `${name()} += 'w';`,
      () => `({ a: ${name()} } = ${object()});`,
      () => `[${name()}] = ${list()};`,
      () => `for (${name()} of ['w']) {}`,
      () => `${list()}.push('w');`,
      () => `${list()}['push']('w');`,
      () => `${list()}[0] = 'w';`,
      () => `${list()}.reverse();`,
      () => `${list()}.forEach((v, i, all) => { all[0] = 'w'; });`,
      () => `[].push.call(${list()}, 'w');`,
      () => `({ k: ${list()} }).k.push('w');`,
      () => `${list()}.slice().push('w');`,
      () => `${object()}.a = 'w';`,
      () => `delete ${object()}.a;`,
      () => `Object.assign(${object()}, { a: 'w' });`,
      () => `[${object()}.a] = ['w'];`,
    ])();
  const build = (): string => `try { rec(new RegExp(${text()}${random() < 0.2 ? ", 'gi'" : ""})); } catch {}`;
  const define = (): string => `${pick(["const", "const", "let", "var"])} ${pick([() => `${name()} = ${text()}`, () => `${list()} = ${items()}`, () => `${object()} = ${fields()}`, () => `{ a } = ${object()}`])()};`;
  const block = (depth: number): string => {
    const nested = (): string =>
      pick([
        () => `{ ${block(depth + 1)} }`,
        () => `if (${pick(["true", "false"])}) { ${block(depth + 1)} }`,
        () => `((${name()}) => { ${block(depth + 1)} })('input');`,
        () => `for (const ${name()} of ['item']) { ${block(depth + 1)} }`,
        () => `try { throw 'error'; } catch (${name()}) { ${block(depth + 1)} }`,
      ])();
    return Array.from({ length: 2 + Math.floor(random() * 5) }, () => pick([define, define, define, () => `try { ${change()} } catch {}`, build, build, depth < 3 ? nested : build])()).join("\n");
  };
  return `const a = 'A', b = 'B'; let c = 'C'; const l = ['x', b], m = ['y']; const o = { a: 'x' }, p = { a: b };\n{\n${block(0)}\n${build()}\n}\n${build()}`;
}
