/** Numbers from 0 to 1. The same seed always gives the same ones. */
export function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Random regexes, and pairs of them that differ only a little. */
export function randomRegexes(seed: number) {
  const random = randomNumbers(seed);
  const below = (n: number): number => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;

  // The odd ones are valid JavaScript that is easy to misread, such as octal codes and ranges that are none.
  const atoms = ["a", "b", "a", "b", "-", "1", ".", "\\w", "\\W", "\\d", "\\s", "[ab]", "[^a]", "[^]", "[]", "[\\w-]", "\\n", "[^\\w]", "\\x61", "\\u0062", "\\012", "[a-\\d]", "[\\d-b]", "\\cJ", "\\x{2}", "\\-", "[\\x2d-1]", "]", "a{", "\\a", "A", "[A-b]", "[^B]"];
  const counts = ["", "", "", "", "", "*", "+", "?", "{2}", "{1,2}", "{0,1}", "{0,3}", "{1,3}?", "{2,5}", "{2,}", "{0}", "*?", "+?"];
  const term = (depth: number): string => {
    const kind = below(24);
    if (kind === 0) return pick(["^", "$"]);
    if (depth > 0 && kind < 6) return `${pick(["(", "(?:", "(?:^|", "("])}${choice(depth - 1)}${pick(["", "", "", "|$"])})${pick(counts)}`;
    if (depth > 0 && kind < 9) return `${pick(["(?=", "(?!", "(?<=", "(?<!"])}${choice(depth - 1)})`;
    return pick(atoms) + pick(counts);
  };
  const terms = (depth: number): string[] => Array.from({ length: below(4) }, () => term(depth));
  const choice = (depth: number): string => Array.from({ length: below(4) ? 1 : 2 }, () => terms(depth).join("")).join("|");

  /** Two versions with the same parts, apart from one that was added, removed or replaced. */
  const pair = (): [string, string] => {
    const [start, end] = [pick(["^", ""]), pick(["$", ""])];
    const parts = [...terms(2), term(2)];
    const other = [...parts];
    other.splice(below(parts.length + 1), below(2), ...(below(3) ? [term(1)] : []));
    const [flags, more] = [pick(["", "s", "i"]), below(6) ? "" : `|${choice(1)}`];
    // Now and then, the i flag is all that changes.
    const later = below(8) ? flags : flags === "i" ? "" : "i";
    return [`${start}${parts.join("")}${end}${more}/${flags}`, `${start}${other.join("")}${end}${more}/${later}`];
  };
  return { pair };
}

export const literal = (text: string): { source: string; flags: string } => ({ source: text.slice(0, text.lastIndexOf("/")), flags: text.slice(text.lastIndexOf("/") + 1) });

/** Every text of up to `length` characters from `chars`. */
export function everyText(chars: string[], length: number): string[] {
  const all = [""];
  let last = [""];
  for (let i = 0; i < length; i++) all.push(...(last = last.flatMap((text) => chars.map((char) => text + char))));
  return all;
}
