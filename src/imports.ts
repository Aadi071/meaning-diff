import path from "node:path";

const ENDINGS = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.mjs", "/index.cjs"];

/** All files that an import such as `./tags` can stand for, the most likely first. Packages are not looked up. */
export function importedFiles(from: string, wanted: string): string[] {
  if (!/^\.\.?(\/|$)/.test(wanted)) return [];
  const base = path.posix.join(path.posix.dirname(from), wanted).replace(/\/$/, "");
  // Outside of the repo.
  if (/^\.\.(\/|$)/.test(base)) return [];
  // TypeScript code imports `./a.ts` as `./a.js`.
  const typed = /\.[cm]?jsx?$/.test(base) ? [base.replace(/js(x?)$/, "ts$1"), base.replace(/js$/, "tsx")] : [];
  return [...ENDINGS.map((ending) => base + ending), ...typed].filter((name) => /\.[cm]?[jt]sx?$/.test(name));
}

/** Files that import one of these files, directly or through other files. */
export function importersOf(files: Iterable<string>, imports: { file: string; wanted: string }[]): Set<string> {
  const importers = new Map<string, string[]>();
  for (const { file, wanted } of imports) {
    for (const name of importedFiles(file, wanted)) {
      if (importers.has(name)) importers.get(name)!.push(file);
      else importers.set(name, [file]);
    }
  }
  const [found, queue] = [new Set<string>(), [...files]];
  for (const name of queue) {
    for (const file of importers.get(name) ?? []) {
      if (found.has(file)) continue;
      found.add(file);
      queue.push(file);
    }
  }
  return found;
}
