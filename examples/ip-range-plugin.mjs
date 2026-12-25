// A small, complete plugin. Use it with: meaning-diff --base main --plugin ./ip-range-plugin.mjs
// It finds IPv4 ranges such as "allowed: 10.0.0.0/8" in YAML and Terraform files.

const RANGE = /^\s*(?:-\s*)?(?:([\w.-]+)\s*[:=]\s*)?\[?["']?((?:\d{1,3}\.){3}\d{1,3}\/\d{1,2})\b/;

const toNumber = (address) => address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
const toAddress = (number) => [24, 16, 8, 0].map((shift) => Math.floor(number / 2 ** shift) % 256).join(".");

/** The first and the last address of a range. */
function limits(range) {
  const [address, bits] = range.split("/");
  const size = 2 ** (32 - Number(bits));
  const first = Math.floor(toNumber(address) / size) * size;
  return [first, first + size - 1];
}

/** The parts of one range that are outside another one. */
function outside([first, last], [from, to]) {
  if (last < from || first > to) return [[first, last]];
  return [[first, from - 1], [to + 1, last]].filter(([start, end]) => start <= end);
}

const show = ([first, last]) => (first === last ? toAddress(first) : `${toAddress(first)} to ${toAddress(last)}`);

export default {
  kind: "ip-range",
  files: /\.(ya?ml|tf)$/,
  labels: { lost: "No longer in the range", gained: "Now in the range" },

  find({ text }) {
    let name = "";
    return text.split("\n").flatMap((line, i) => {
      // A list item has no name of its own, so it gets the last one above it.
      name = /^\s*([\w.-]+)\s*[:=]/.exec(line)?.[1] ?? name;
      const [, own, range] = RANGE.exec(line) ?? [];
      return range ? [{ address: own ?? name, line: i + 1, text: range, value: range }] : [];
    });
  },

  async compare(before, after) {
    const [old, now] = [limits(before), limits(after)];
    const [lost, gained] = [outside(old, now).map(show), outside(now, old).map(show)];
    const summary = lost.length || gained.length ? `${old[1] - old[0] + 1} addresses before, ${now[1] - now[0] + 1} now.` : "Covers exactly the same addresses.";
    return { certainty: "exact", lost, gained, summary };
  },
};
