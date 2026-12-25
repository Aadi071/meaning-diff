import cronstrue from "cronstrue";
import type { Comparison } from "../types.js";
import { countRuns, meaning, onlyIn, parseSchedule, spelledOut, type Schedule, type System } from "./schedule.js";

export interface Cron {
  schedule: string;
  timeZone?: string;
  system: System;
}

const DAYS = 28;
const EXAMPLES = 3;

/** The time zone that is used, or nothing when only the cluster knows it. */
function zoneOf({ timeZone, system }: Cron): string | undefined {
  if (timeZone === undefined) return system === "kubernetes" ? undefined : "UTC";
  return /^(Etc\/)?(UTC|UCT|GMT|Zulu|Universal)$/i.test(timeZone) ? "UTC" : timeZone;
}

const NEVER: Schedule = { minutes: [], hours: [], runsOn: () => false, eitherDay: false, unclearDay: false };
const never = (schedule: Schedule): boolean => meaning(schedule) === meaning(NEVER);

const zoneName = (zone: string | undefined): string => zone ?? "the cluster's own time zone";

/** The day after `now` on the calendar of a time zone. Throws when the time zone does not exist. */
function tomorrow(now: Date, zone = "UTC"): Date {
  const parts = new Intl.DateTimeFormat("en", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(now);
  const [year, month, day] = ["year", "month", "day"].map((type) => Number(parts.find((part) => part.type === type)!.value));
  return new Date(Date.UTC(year!, month! - 1, day! + 1));
}

export function compareCrons(before: Cron, after: Cron, now = new Date()): Comparison {
  const [oldZone, newZone] = [zoneOf(before), zoneOf(after)];
  let [old, next]: (Schedule | undefined)[] = [];
  let start: Date;
  let side = "old";
  try {
    old = parseSchedule(before.schedule, before.system);
    tomorrow(now, oldZone);
    side = "new";
    next = parseSchedule(after.schedule, after.system);
    start = tomorrow(now, newZone);
  } catch (error) {
    return { certainty: "unknown", lost: [], gained: [], summary: `The ${side} schedule is not valid. ${(error as Error).message}` };
  }

  const equal = meaning(old) === meaning(next);
  const moved = oldZone !== newZone;
  const unclear = [before, after].some(({ system }, i) => system !== "kubernetes" && [old, next][i]!.unclearDay);
  const notes = dayNotes(old, next, unclear, after.system);
  const zones = `The time zone changed from ${zoneName(oldZone)} to ${zoneName(newZone)}`;
  const effect = oldZone && newZone ? "so the runs move" : "so the runs may move";
  const certainty = unclear ? "unknown" : "exact";
  if (equal && !moved) {
    return { certainty: "exact", lost: [], gained: [], summary: never(next) ? "Neither schedule ever runs." : "Runs at exactly the same times.", notes };
  }
  if (never(next)) notes.push("The new schedule never runs, because no day matches it.");
  if (equal) {
    const altered = onlyIn(next, NEVER, start, 1).map((example) => ({ example, before: zoneName(oldZone), after: zoneName(newZone) }));
    return { certainty: "exact", lost: [], gained: [], altered, summary: `Runs at the same times on the clock. ${zones}, ${effect}.`, notes };
  }
  const [was, is] = [countRuns(old, start, DAYS), countRuns(next, start, DAYS)].map((count) => count.toLocaleString("en-US"));
  const texts = [
    `Before: ${describe(before)}. Now: ${describe(after)}.`,
    `Runs in the next ${DAYS} days: ${was} → ${is}${moved ? "" : ` (${zoneName(newZone)})`}.`,
    ...(moved ? [`${zones}, ${effect}. Times are on the clock of each zone.`] : []),
  ];
  return { certainty, lost: onlyIn(old, next, start, EXAMPLES), gained: onlyIn(next, old, start, EXAMPLES), summary: texts.join(" "), notes };
}

function describe({ schedule }: Cron): string {
  try {
    const text = cronstrue.toString(spelledOut(schedule), { use24HourTimeFormat: true });
    return text.charAt(0).toLowerCase() + text.slice(1);
  } catch {
    return schedule;
  }
}

function dayNotes(old: Schedule, next: Schedule, unclear: boolean, system: System): string[] {
  if (!old.eitherDay && !next.eitherDay) return [];
  const which = !next.eitherDay ? "The old schedule sets" : !old.eitherDay ? "The new schedule sets" : "Both schedules set";
  const notes = [`${which} the day of the month and the day of the week. It then runs when either of them matches, not only when both do.`];
  if (unclear) {
    const who = system === "github" ? "GitHub does not document" : "Cron versions disagree about";
    notes.push(`${who} what a day field that starts with * means together with the other day field. This result assumes that either one is enough.`);
  }
  return notes;
}
