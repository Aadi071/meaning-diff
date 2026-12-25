import { isMap, isScalar, isSeq, LineCounter, parseAllDocuments, type YAMLMap } from "yaml";
import type { Found, MeaningPlugin, SourceFile } from "../types.js";
import { compareCrons, type Cron } from "./compare.js";

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const CRON_JOB = /^[\s-]*kind:\s*["']?CronJob\b/m;

export function findCrons({ path, text }: SourceFile): Found<Cron>[] {
  const workflow = WORKFLOW.test(path);
  if (!workflow && !CRON_JOB.test(text)) return [];
  const lineCounter = new LineCounter();
  const documents = [...parseAllDocuments(text, { lineCounter })];
  for (const { errors } of documents) if (errors[0]) throw errors[0];

  const found: Found<Cron>[] = [];
  const add = (address: string, node: unknown, zone: unknown, system: Cron["system"]): void => {
    if (node === undefined || node === null) return;
    // Templates such as {{ .Values.schedule }} are read as something else than text.
    if (!isScalar(node)) throw new Error("a schedule is not plain text");
    const schedule = String(node.value ?? "");
    const timeZone = typeof zone === "string" ? zone : undefined;
    found.push({
      address,
      line: lineCounter.linePos(node.range?.[0] ?? 0).line,
      text: timeZone ? `${schedule} (${timeZone})` : schedule,
      value: { schedule, system, ...(timeZone && { timeZone }) },
    });
  };
  const cronJob = (item: YAMLMap): void => {
    if (item.get("kind") !== "CronJob") return;
    const name = [item.getIn(["metadata", "namespace"]), item.getIn(["metadata", "name"])].filter(Boolean).join("/");
    add(`CronJob ${name}`.trim(), item.getIn(["spec", "schedule"], true), item.getIn(["spec", "timeZone"]), "kubernetes");
  };

  for (const document of documents) {
    const top = document.contents;
    if (!isMap(top)) continue;
    const items = top.getIn(workflow ? ["on", "schedule"] : ["items"], true);
    const entries = isSeq(items) ? items.items.filter((item) => isMap(item)) : [];
    if (workflow) for (const entry of entries) add("schedule", entry.get("cron", true), entry.get("timezone"), "github");
    else [top as YAMLMap, ...entries].forEach(cronJob);
  }
  return found;
}

export const cron: MeaningPlugin<Cron> = {
  kind: "cron",
  files: /\.ya?ml$/,
  labels: { lost: "No longer runs", gained: "Now runs" },
  find: findCrons,
  compare: async (before, after) => compareCrons(before, after),
};
