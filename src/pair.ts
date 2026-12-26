import { isDeepStrictEqual } from "node:util";
import type { Found } from "./types.js";

export interface Item extends Found {
  file: string;
  /** Equal for the old and the new version of the same thing. */
  key: string;
}

export interface Pairs {
  /** `guessed` means that one name had several changed items, and that only the place of these two speaks for the pair. */
  changed: { before: Item; after: Item; guessed: boolean }[];
  added: Item[];
  removed: Item[];
}

type Pair = [before: Item, after: Item];

/** From this likeness on, a text counts as a new version of another one. 1 means equal. Chosen with changes from real projects. */
const ALIKE = 0.4;
/** Comparing every old text with every new one takes too long above this number of combinations. */
const MOST_COMBINATIONS = 100_000;

/** Find what changed. Items that are equal on both sides are left out, also when they moved to another place. */
export function pair(before: Item[], after: Item[]): Pairs {
  const changed: Pairs["changed"] = [];
  let removed: Item[] = [];
  let added: Item[] = [];
  const [old, now] = [Map.groupBy(before, ({ key }) => key), Map.groupBy(after, ({ key }) => key)];
  for (const key of new Set([...old.keys(), ...now.keys()])) {
    const all: [Item[], Item[]] = [old.get(key) ?? [], now.get(key) ?? []];
    const equal = equalPairs(...all);
    const several = Math.max(all[0].length, all[1].length) - equal.length > 1;
    const { alike, unclear } = alikePairs(...all, equal);
    const close = samePlace(...all, [...equal, ...alike]);
    const place = new Map(all[1].map((item, i) => [item, i]));
    const pairs = [...alike, ...close].sort((a, b) => place.get(a[1])! - place.get(b[1])!);
    const byPlace = new Set([...unclear, ...close]);
    changed.push(...pairs.map((both) => ({ before: both[0], after: both[1], guessed: several && byPlace.has(both) })));
    const [left, right] = without(...all, [...equal, ...pairs]);
    removed.push(...left);
    added.push(...right);
  }
  [removed, added] = without(removed, added, equalPairs(removed, added));
  return { changed, added, removed };
}

/** What is left of both lists without the pairs. */
function without(before: Item[], after: Item[], pairs: Pair[]): [Item[], Item[]] {
  const used = new Set(pairs.flat());
  return [before.filter((item) => !used.has(item)), after.filter((item) => !used.has(item))];
}

function equalPairs(before: Item[], after: Item[]): Pair[] {
  const rest = [...after];
  return before.flatMap((item) => {
    const at = rest.findIndex((other) => isDeepStrictEqual(other.value, item.value));
    return at < 0 ? [] : [[item, rest.splice(at, 1)[0]!] satisfies Pair];
  });
}

/** Pairs of texts that look alike, the most alike first. A pair is unclear when another one would have been just as good. */
function alikePairs(before: Item[], after: Item[], known: Pair[]): { alike: Pair[]; unclear: Set<Pair> } {
  const [alike, unclear]: [Pair[], Set<Pair>] = [[], new Set()];
  const [left, right] = without(before, after, known);
  if (left.length * right.length > MOST_COMBINATIONS) return { alike, unclear };
  const [old, now] = [left.map(({ text }) => parts(text)), right.map(({ text }) => parts(text))];
  const options = left.flatMap((_, i) => right.map((_, j) => ({ i, j, likeness: likeness(old[i]!, now[j]!) }))).filter(({ likeness }) => likeness >= ALIKE);
  // Among equally good ones, the order in the code decides.
  options.sort((a, b) => b.likeness - a.likeness || Math.abs(a.i - a.j) - Math.abs(b.i - b.j));
  // The likeness with which each one was paired.
  const [usedLeft, usedRight] = [new Map<number, number>(), new Map<number, number>()];
  for (const option of options) {
    if (usedLeft.has(option.i) || usedRight.has(option.j)) continue;
    const both: Pair = [left[option.i]!, right[option.j]!];
    // Only a better pair rules out another option. One that was just as good could have gone either way.
    const asGood = options.filter(({ i, j, likeness }) => likeness === option.likeness && (i === option.i) !== (j === option.j) && (usedLeft.get(i) ?? likeness) === likeness && (usedRight.get(j) ?? likeness) === likeness);
    if (asGood.some(({ i, j }) => left[i]!.text !== both[0].text || right[j]!.text !== both[1].text)) unclear.add(both);
    usedLeft.set(option.i, option.likeness);
    usedRight.set(option.j, option.likeness);
    alike.push(both);
  }
  return { alike, unclear };
}

/** Pairs of what is left between the same neighbours, in order. */
function samePlace(before: Item[], after: Item[], known: Pair[]): Pair[] {
  const place = (list: Item[], side: 0 | 1): Map<number, Item[]> => {
    const numbers = new Map(known.map((both, i) => [both[side], i]));
    const places = new Map<number, Item[]>();
    let last = -1;
    for (const item of list) {
      const number = numbers.get(item);
      if (number !== undefined) last = number;
      else if (places.has(last)) places.get(last)!.push(item);
      else places.set(last, [item]);
    }
    return places;
  };
  const now = place(after, 1);
  return [...place(before, 0)].flatMap(([where, items]) => items.flatMap((item, i) => (now.get(where)?.[i] ? [[item, now.get(where)![i]!] satisfies Pair] : [])));
}

/** How often each two characters in a row are in a text. */
function parts(text: string): Map<string, number> {
  const found = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i++) found.set(text.slice(i, i + 2), (found.get(text.slice(i, i + 2)) ?? 0) + 1);
  return found;
}

/** From 0 for two texts that have nothing in common to 1 for equal ones. */
function likeness(one: Map<string, number>, other: Map<string, number>): number {
  let [common, all] = [0, 0];
  for (const [part, count] of one) common += Math.min(count, other.get(part) ?? 0);
  for (const count of [...one.values(), ...other.values()]) all += count;
  return all ? (2 * common) / all : 0;
}
