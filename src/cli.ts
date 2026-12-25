#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { currentPullRequest, publish } from "./github.js";
import { show, type Regex } from "./regex/syntax.js";
import { FORMATS, markdown, text, type Format } from "./report.js";
import { BUILT_IN, check, labelsOf } from "./run.js";
import { SetupError, type Change, type MeaningPlugin, type Report } from "./types.js";

const HELP = `Usage:
  meaning-diff [folder] --base <ref> [options]   compare the changes in a repo
  meaning-diff regex <old> <new>                 compare two regexes
  meaning-diff cron <old> <new>                  compare two cron schedules (UTC)

Shows what a changed regex or cron schedule now does differently, with examples.
A regex can be given as text, or with flags as /text/i.

Options:
  -b, --base <ref>     branch, tag or commit to compare with, from where the branches
                       split. Not needed for a pull request in GitHub Actions
      --head <ref>     check this instead of the working folder
  -f, --format <name>  text (default), json, or github (job summary and comment)
  -p, --plugin <file>  also use this plugin. Can be given more than once
  -h, --help           show this help
  -v, --version        show the version

Exit codes:
  0  finished, whether or not something changed
  2  the check could not finish

Project files are only read, never run. A plugin is code, so only use one that you trust.`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: "string", short: "b" },
      head: { type: "string" },
      format: { type: "string", short: "f", default: "text" },
      plugin: { type: "string", short: "p", multiple: true, default: [] },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    console.log((JSON.parse(manifest) as { version: string }).version);
    return 0;
  }
  const format = values.format as Format;
  if (!FORMATS.includes(format)) throw new SetupError(`Unknown format: ${format}`);

  const [first, ...rest] = positionals;
  if (first === "regex" || first === "cron") {
    if (rest.length !== 2) throw new SetupError(`Give two values, for example: meaning-diff ${first} ${first === "regex" ? "'^a|b$' '^(a|b)$'" : "'0 2 * * *' '0 2 * * 1'"}`);
    const report = await direct(first, rest[0]!, rest[1]!);
    console.log(format === "json" ? JSON.stringify(report, null, 2) : format === "github" ? markdown(report) : text(report));
    return 0;
  }
  if (rest.length) throw new SetupError("Give at most one folder");

  const pullRequest = format === "github" ? currentPullRequest() : undefined;
  try {
    const report = await check({
      dir: first ?? process.cwd(),
      ...(values.base !== undefined && { base: values.base }),
      ...(values.head !== undefined && { head: values.head }),
      ...(pullRequest && { pullRequest }),
      plugins: await loadPlugins(values.plugin),
    });
    console.log(format === "json" ? JSON.stringify(report, null, 2) : text(report));
    if (format === "github") await publish(markdown(report), report.changes.length > 0, pullRequest);
    return 0;
  } catch (error) {
    // An older comment would now be wrong, so it must say that this check failed.
    if (format === "github" && error instanceof SetupError) {
      await publish("### meaning-diff\n\nThe check could not finish, so nothing is known about the changes. The log of this job has the reason.", false, pullRequest);
    }
    throw error;
  }
}

/** Compare two values from the command line, as if they were one change in a repo. */
async function direct(kind: "regex" | "cron", before: string, after: string): Promise<Report> {
  const plugin = BUILT_IN.find((item) => item.kind === kind)!;
  const [old, now] = [before, after].map((value) => (kind === "regex" ? asRegex(value) : { schedule: value, system: "cron" }));
  const shown = (value: unknown): string => (kind === "regex" ? show(value as Regex) : (value as { schedule: string }).schedule);
  const side = (value: unknown): Change["before"] => ({ file: "", line: 0, text: shown(value) });
  const change: Change = { kind, address: "", before: side(old), after: side(now), ...(await plugin.compare(old, now)) };
  return { base: "", head: "", labels: { [kind]: labelsOf(plugin) }, changes: [change], added: [], removed: [], unread: [] };
}

/** `/text/i` is a regex with flags. Anything else is the text of one. */
function asRegex(value: string): Regex {
  const [, source, flags] = /^\/(.+)\/([a-z]*)$/s.exec(value) ?? [];
  return source === undefined ? { source: value, flags: "" } : { source, flags: flags! };
}

async function loadPlugins(names: string[]): Promise<MeaningPlugin[]> {
  const plugins: MeaningPlugin[] = [];
  for (const name of names) {
    let loaded: { default?: MeaningPlugin | MeaningPlugin[] };
    try {
      loaded = (await import(pathToFileURL(path.resolve(name)).href)) as typeof loaded;
    } catch (error) {
      throw new SetupError(`Plugin ${name} could not be loaded: ${(error as Error).message}`);
    }
    for (const plugin of [loaded.default].flat()) {
      if (!plugin?.kind || !(plugin.files instanceof RegExp) || !plugin.find || !plugin.compare) {
        throw new SetupError(`Plugin ${name} needs a default export with kind, files, find and compare`);
      }
      plugins.push(plugin);
    }
  }
  return plugins;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const expected = error instanceof SetupError || String((error as { code?: string }).code).startsWith("ERR_PARSE_ARGS");
    console.error(`meaning-diff: ${expected ? (error as Error).message : ((error as Error).stack ?? String(error))}`);
    process.exitCode = 2;
  },
);
