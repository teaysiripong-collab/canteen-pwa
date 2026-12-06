/**
 * Business dates are Bangkok dates. The server runs in UTC, so `new Date()` rolls over to
 * the next day at 17:00 local time — which would mark food as expired a shift early and
 * put the night shift's movements on the wrong day.
 */
export const BUSINESS_TIME_ZONE = "Asia/Bangkok";

const isoFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Today as YYYY-MM-DD in the canteen's timezone. */
export function todayIso(now: Date = new Date()): string {
  return isoFormatter.format(now);
}

/** Adds (or subtracts) whole days to a YYYY-MM-DD string without touching timezones. */
export function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to`; negative when `to` is in the past. */
export function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000);
}

const thaiDateFormatter = new Intl.DateTimeFormat("th-TH", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** "พ. 10 มี.ค. 2574" — a YYYY-MM-DD business date as Thai staff read it (Buddhist year). */
export function formatThaiDate(isoDate: string): string {
  return thaiDateFormatter.format(new Date(`${isoDate}T00:00:00Z`));
}

/** True for a YYYY-MM-DD string that names a real calendar day (rejects 2026-13-01, 2026-02-30). */
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
