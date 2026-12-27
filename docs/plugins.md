# Writing a plugin

A plugin teaches meaning-diff one more format. It is a module whose default export is a plugin, or a list of them. Use it with `--plugin ./my-plugin.mjs`.

```ts
interface MeaningPlugin<T> {
  kind: string;
  files: RegExp;
  labels?: { lost?: string; gained?: string; quote?: boolean };
  dependent?: RegExp;
  find(file: { path: string; text: string }, readFile?: (path: string) => string | undefined): { address: string; line: number; text: string; value: T; notes?: string[] }[];
  compare(before: T, after: T, context?: Context): Promise<Comparison>;
}
```

**`kind`** is used in the report, such as `ip-range`.

**`files`** says which files to read. It is tested on the path from the repo root, with forward slashes.

**`labels`** introduce the examples. The defaults are "No longer included" and "Now included". With `quote: true`, examples are put in quotes, so that spaces are visible.

**`find`** returns the items in one version of a file. It is called for both versions of each changed file.

- `readFile` gives the text of another file in the same version, with its path from the repo root.
- `address` is the name an item belongs to. It must stay the same when code moves, so do not put a line number in it.
- `text` is shown in the report. Items with the same text count as unchanged.
- `value` is what `compare` gets.
- `notes` are added to the report when the item changed.
- Throw when the file cannot be read. It is then listed as "Not checked".

**`dependent`** is only needed when `find` uses `readFile`. An unchanged JavaScript or TypeScript file that contains it is checked too, when it imports a changed file.

**`compare`** gets the two values of a changed item.

```ts
interface Comparison {
  certainty: "exact" | "sampled" | "unknown";
  lost: string[];
  gained: string[];
  altered?: { example: string; before: string; after: string }[];
  summary?: string;
  because?: string;
  samples?: number;
  notes?: string[];
}
```

- `lost` and `gained` are examples, up to three of each. Only return examples that you confirmed.
- `altered` is for things that are in both versions, but with another outcome.
- `certainty` is "exact" only when nothing else can differ. For "sampled", say why in `because`. For "unknown", give the reason in `summary`.
- `context.tests(words)` returns test files of the repo that contain one of the words. They are a good source of examples.

[`examples/ip-range-plugin.mjs`](../examples/ip-range-plugin.mjs) is a small, complete example.
