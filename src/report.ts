import { example, visible } from "./show.js";
import type { Change, Labels, Report, Single } from "./types.js";

export const FORMATS = ["text", "json", "github"] as const;
export type Format = (typeof FORMATS)[number];

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

type Outcome = "different" | "unknown" | "equal";

function outcome({ certainty, lost, gained, altered }: Change): Outcome {
  if (lost.length || gained.length || altered?.length) return "different";
  return certainty === "unknown" ? "unknown" : "equal";
}

/** One line that says what was found, without claiming more than was checked. */
export function headline({ changes, added, removed, unread }: Report): string {
  const missing = unread.length ? ` ${count(unread.length, "file")} could not be checked.` : "";
  const single = [added.length && `${added.length} added`, removed.length && `${removed.length} removed`].filter(Boolean).join(", ");
  if (!changes.length) return `${single ? `Nothing to compare: ${single}.` : "No changed regex or schedule found."}${missing}`;
  const kinds = [...Map.groupBy(changes, ({ kind }) => kind)].map(([kind, list]) => (kind === "regex" ? count(list.length, "regex", "regexes") : kind === "cron" ? count(list.length, "cron schedule") : `${list.length} ${kind}`));
  const n = (wanted: Outcome): number => changes.filter((change) => outcome(change) === wanted).length;
  const parts = [
    n("different") && `${n("different")} with a difference`,
    n("unknown") && `${n("unknown")} that could not be compared`,
    n("equal") && `${n("equal")} without a known difference`,
  ].filter(Boolean);
  return `${kinds.join(" and ")} changed: ${parts.join(", ")}.${single ? ` Also ${single}.` : ""}${missing}`;
}

export function certainty({ certainty, because, samples }: Change | Omit<Change, "kind" | "address" | "before" | "after">): string {
  if (certainty === "exact") return "exact";
  if (certainty === "unknown") return "not known";
  return `sampled${samples === undefined ? "" : ` (${samples.toLocaleString("en-US")} samples)`}${because ? `, because of ${because}` : ""}`;
}

/** The lines that explain a comparison. `mark` is used for text that comes from the repo or was made up. */
function details(change: Change, labels: Labels, mark: (text: string) => string): [label: string, text: string][] {
  const list = (items: string[]): string => items.map((item) => mark(example(item, labels.quote))).join(", ");
  const lines: [string, string][] = [];
  if (change.lost.length) lines.push([labels.lost, list(change.lost)]);
  if (change.gained.length) lines.push([labels.gained, list(change.gained)]);
  for (const { example: text, before, after } of change.altered ?? []) {
    lines.push([labels.quote ? "In" : "At", `${mark(example(text, labels.quote))}: ${mark(example(before, labels.quote))} → ${mark(example(after, labels.quote))}`]);
  }
  return lines;
}

const place = ({ file, line, address }: Pick<Single, "file" | "line" | "address">): string => `${file}:${line}${address ? ` > ${address}` : ""}`;

export function text(report: Report): string {
  const lines: string[] = [];
  for (const change of report.changes) {
    const result = outcome(change) === "unknown" ? `Could not compare: ${change.summary ?? "no reason given"}` : change.summary;
    if (change.after.file) lines.push(place({ ...change.after, address: change.address }));
    lines.push(`  - ${visible(change.before.text)}`, `  + ${visible(change.after.text)}`);
    if (result) lines.push(`  ${visible(result)}`);
    for (const [label, value] of details(change, report.labels[change.kind]!, (part) => part)) lines.push(`  ${label}${/^(In|At)$/.test(label) ? "" : ":"} ${value}`);
    for (const note of change.notes ?? []) lines.push(`  Note: ${visible(note)}`);
    lines.push(`  Certainty: ${certainty(change)}`, "");
  }
  for (const [title, items] of [["Added", report.added], ["Removed", report.removed]] as const) {
    if (items.length) lines.push(`${title}, not compared (${items.length})`, ...items.map((item) => `  ${place(item)}  ${visible(item.text)}`), "");
  }
  if (report.unread.length) lines.push(`Not checked (${report.unread.length})`, ...report.unread.map(({ file, problem }) => `  ${file}: ${visible(problem)}`), "");
  // Two values from the command line need no overview.
  return report.base ? [...lines, headline(report)].join("\n") : lines.join("\n").trimEnd();
}

/** Text from the repo goes into code marks, so it cannot add links, mentions or markup to a comment. */
function code(value: string): string {
  const flat = value.replace(/\s*\n\s*/g, " ");
  const longest = Math.max(0, ...[...flat.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  // Markdown takes one space away at each end, but only when both ends have one.
  const space = longest || /^ .* $/.test(flat) ? " " : "";
  return `${fence}${space}${flat || " "}${space}${fence}`;
}

/** Escape text that is not in code marks. */
const plain = (value: string): string => visible(value).replace(/[\\`*_[\]<>|#@~$]/g, (sign) => (sign === "@" ? "@\u200b" : `\\${sign}`));

/** Both versions below each other, in the colours of a diff. */
function diff(before: string, after: string): string[] {
  const [old, now] = [visible(before), visible(after)];
  const longest = Math.max(2, ...[...`${old}\n${now}`.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return [`${fence}diff`, `- ${old}`, `+ ${now}`, fence];
}

const fold = (title: string, lines: string[]): string[] => ["<details>", `<summary>${title}</summary>`, "", ...lines, "", "</details>", ""];

const SHOWN = 20;

/** A comment for the pull request. `limit` keeps it below the size that GitHub accepts. */
export function markdown(report: Report, limit = 60_000): string {
  const lines = ["### meaning-diff", "", ...(report.base ? [plain(headline(report)), ""] : [])];
  const sections = report.changes.map((change) => {
    const result = outcome(change) === "unknown" ? `Could not compare: ${change.summary ?? "no reason given"}` : (change.summary ?? "");
    const title = change.after.file && `#### ${code(`${change.after.file}:${change.after.line}`)}${change.address ? ` ${code(change.address)}` : ""}`;
    const found = details(change, report.labels[change.kind]!, code).map(([label, value]) => `- ${label}${/^(In|At)$/.test(label) ? "" : ":"} ${value}`);
    return [...(title ? [title, ""] : []), ...diff(change.before.text, change.after.text), "", plain(result), "", ...found, ...(change.notes ?? []).map((note) => `- Note: ${plain(note)}`), `- Certainty: ${plain(certainty(change))}`, ""];
  });
  lines.push(...sections.slice(0, SHOWN).flat());
  if (sections.length > SHOWN) lines.push(...fold(`${sections.length - SHOWN} more`, sections.slice(SHOWN).flat()));
  for (const [title, items] of [["added", report.added], ["removed", report.removed]] as const) {
    if (items.length) lines.push(...fold(`${items.length} ${title}, not compared`, items.map((item) => `- ${code(`${item.file}:${item.line}`)}${item.address ? ` ${code(item.address)}` : ""}: ${code(visible(item.text))}`)));
  }
  if (report.unread.length) lines.push(...fold(`${count(report.unread.length, "file")} not checked`, report.unread.map(({ file, problem }) => `- ${code(file)}: ${plain(problem)}`)));
  if (report.base) lines.push(`<sub>Compared with ${report.base.slice(0, 9)}.</sub>`);

  const full = lines.join("\n");
  if (full.length <= limit) return full;
  // Cutting inside a code block or a fold would break the page, so give the short version.
  return [...lines.slice(0, 3), "", "The full list is too long for a comment. It is in the log of this job."].join("\n");
}
