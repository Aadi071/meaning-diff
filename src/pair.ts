import { isDeepStrictEqual } from "node:util";
import type { Found } from "./types.js";

export interface Item extends Found {
  file: string;
  /** Equal for the old and the new version of the same thing. */
  key: string;
}

export interface Pairs {
  /** `guessed` means that one name had several changed items, so they were paired in order. */
  changed: { before: Item; after: Item; guessed: boolean }[];
  added: Item[];
  removed: Item[];
}

/** Find what changed. Items that are equal on both sides are left out, also when they moved to another place. */
export function pair(before: Item[], after: Item[]): Pairs {
  const changed: Pairs["changed"] = [];
  let removed: Item[] = [];
  let added: Item[] = [];
  const [old, now] = [Map.groupBy(before, ({ key }) => key), Map.groupBy(after, ({ key }) => key)];
  for (const key of new Set([...old.keys(), ...now.keys()])) {
    const [left, right] = withoutEqual(old.get(key) ?? [], now.get(key) ?? []);
    const both = Math.min(left.length, right.length);
    const guessed = Math.max(left.length, right.length) > 1;
    for (let i = 0; i < both; i++) changed.push({ before: left[i]!, after: right[i]!, guessed });
    removed.push(...left.slice(both));
    added.push(...right.slice(both));
  }
  [removed, added] = withoutEqual(removed, added);
  return { changed, added, removed };
}

function withoutEqual(before: Item[], after: Item[]): [Item[], Item[]] {
  const rest = [...after];
  const left = before.filter((item) => {
    const at = rest.findIndex((other) => isDeepStrictEqual(other.value, item.value));
    if (at >= 0) rest.splice(at, 1);
    return at < 0;
  });
  return [left, rest];
}
