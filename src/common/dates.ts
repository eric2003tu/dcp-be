/** Today as YYYY-MM-DD (UTC), the format every business date uses in the API. */
export const today = () => new Date().toISOString().slice(0, 10);

/** Today in Kigali (UTC+2, no daylight saving) as YYYY-MM-DD. */
export const kigaliToday = (now = Date.now()) => new Date(now + 2 * 3_600_000).toISOString().slice(0, 10);

/** Adds days to a YYYY-MM-DD date. */
export const addDays = (value: string, days: number) =>
  new Date(Date.parse(`${value}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** A `@db.Date` value as YYYY-MM-DD, or '' when absent. */
export const day = (value: Date | null | undefined) =>
  value ? value.toISOString().slice(0, 10) : '';

/** A timestamp as an ISO string, or '' when absent. */
export const iso = (value: Date | null | undefined) => (value ? value.toISOString() : '');

/** YYYY-MM-DD to a Date at UTC midnight, for `@db.Date` columns. */
export const toDay = (value: string) => new Date(`${value}T00:00:00.000Z`);

export const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

const DAY_MS = 86_400_000;
/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export const daysBetween = (from: string, to: string) =>
  Math.floor((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** Adds months to a YYYY-MM-DD date, keeping the day where the month allows. */
export function addMonths(value: string, months: number): string {
  const date = toDay(value);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return day(target);
}
