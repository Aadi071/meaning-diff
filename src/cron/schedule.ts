/** Where a schedule is used. The rules are not the same everywhere. */
export type System = "github" | "kubernetes" | "cron";

export interface Schedule {
  minutes: number[];
  hours: number[];
  /** Whether it runs on a day. `weekday` is 0 for Sunday. */
  runsOn(month: number, date: number, weekday: number): boolean;
  /** Both day fields are set, so that it runs when either of them matches. */
  eitherDay: boolean;
  /** A day field with a star and a step is used together with the other day field. Systems disagree about what this means. */
  unclearDay: boolean;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};
const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of the month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTHS },
  { name: "day of the week", min: 0, max: 6, names: WEEKDAYS },
];

/** Write a macro such as @daily as five fields. */
export const spelledOut = (text: string): string => MACROS[text.trim().toLowerCase()] ?? text.trim();

/** Read the five fields. Throws with the reason when the text is not a schedule. */
export function parseSchedule(text: string, system: System): Schedule {
  if (text.trim().startsWith("@") && system === "github") throw new Error(`GitHub does not support "${text.trim()}".`);
  const fields = spelledOut(text).split(/\s+/);
  if (fields.length !== 5) throw new Error(`"${text}" does not have five fields.`);
  const [minutes, hours, dates, months, weekdays] = fields.map((field, i) => parseField(field, i, system)) as [Field, Field, Field, Field, Field];
  const eitherDay = !dates.any && !weekdays.any;
  return {
    minutes: minutes.values,
    hours: hours.values,
    runsOn: (month, date, weekday) => {
      const [byDate, byWeekday] = [dates.values.includes(date), weekdays.values.includes(weekday)];
      return months.values.includes(month) && (eitherDay ? byDate || byWeekday : byDate && byWeekday);
    },
    eitherDay,
    unclearDay: eitherDay && [fields[2]!, fields[4]!].some((field) => field.startsWith("*")),
  };
}

interface Field {
  values: number[];
  /** Set to `*`, so that it does not limit anything. */
  any: boolean;
}

function parseField(text: string, index: number, system: System): Field {
  const { name, min, max, names } = FIELDS[index]!;
  // Only some systems take 7 for Sunday. Kubernetes refuses it.
  const top = index === 4 && system !== "kubernetes" ? 7 : max;
  const number = (part: string): number => {
    const known = names?.indexOf(part.toLowerCase()) ?? -1;
    const value = known >= 0 ? known + min : /^\d+$/.test(part) ? Number(part) : NaN;
    if (!(value >= min && value <= top)) throw new Error(`"${part}" is not a valid ${name}.`);
    return value;
  };
  const values = new Set<number>();
  let any = false;
  for (const part of text.split(",")) {
    const [range = "", step, ...more] = part.split("/");
    const every = step === undefined ? 1 : /^[1-9]\d*$/.test(step) ? Number(step) : NaN;
    if (more.length || Number.isNaN(every)) throw new Error(`"${part}" is not a valid ${name}.`);
    let [from, to] = [min, max];
    if (range === "*" || (range === "?" && system === "kubernetes")) any ||= every === 1;
    else {
      const [first = "", last, ...rest] = range.split("-");
      if (rest.length) throw new Error(`"${part}" is not a valid ${name}.`);
      from = number(first);
      to = last !== undefined ? number(last) : step === undefined ? from : max;
      if (to < from) throw new Error(`"${range}" goes backwards, which is not valid in the ${name} field.`);
    }
    for (let value = from; value <= to; value += every) values.add(index === 4 ? value % 7 : value);
  }
  return { values: [...values].sort((a, b) => a - b), any };
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Equal for two schedules that always run at the same moments, however they are written. */
export function meaning({ minutes, hours, runsOn }: Schedule): string {
  let days = "";
  DAYS_IN_MONTH.forEach((count, month) => {
    for (let date = 1; date <= count; date++) for (let weekday = 0; weekday < 7; weekday++) days += runsOn(month + 1, date, weekday) ? 1 : 0;
  });
  return days.includes("1") ? `${minutes} ${hours} ${days}` : "never";
}

/** A day on the calendar, without a time zone. */
const dayAfter = (start: Date, days: number): Date => new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + days));
const isOn = ({ runsOn }: Schedule, day: Date): boolean => runsOn(day.getUTCMonth() + 1, day.getUTCDate(), day.getUTCDay());

/** Runs in the `days` full days from `start`. */
export function countRuns(schedule: Schedule, start: Date, days: number): number {
  const active = Array.from({ length: days }, (_, i) => dayAfter(start, i)).filter((day) => isOn(schedule, day));
  return active.length * schedule.hours.length * schedule.minutes.length;
}

/** Leap days repeat with the same weekday after 28 years, so this many days show every case. */
const LONGEST_SEARCH = 366 * 28;

/** The first runs from `start` that one schedule has and the other does not. */
export function onlyIn(schedule: Schedule, other: Schedule, start: Date, count: number): string[] {
  const all = times(schedule);
  const known = new Set(times(other));
  const extra = all.filter((time) => !known.has(time));
  const found: string[] = [];
  for (let i = 0; i < LONGEST_SEARCH && found.length < count; i++) {
    const day = dayAfter(start, i);
    if (!isOn(schedule, day)) continue;
    const [weekday, date, month] = day.toUTCString().replace(",", "").split(" ");
    // The year is only needed when it is not the coming one.
    const year = i < 300 ? "" : ` ${day.getUTCFullYear()}`;
    for (const time of (isOn(other, day) ? extra : all).slice(0, count - found.length)) found.push(`${weekday} ${Number(date)} ${month}${year} ${time}`);
  }
  return found;
}

const two = (value: number): string => String(value).padStart(2, "0");
const times = ({ hours, minutes }: Schedule): string[] => hours.flatMap((hour) => minutes.map((minute) => `${two(hour)}:${two(minute)}`));
