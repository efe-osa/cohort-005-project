export const HOUR_MS = 60 * 60_000;
export const DAY_MS = 24 * HOUR_MS;

/** As the database stores times, so the two can be compared. */
export function daysAgo(days: number, now: Date) {
  return new Date(now.getTime() - days * DAY_MS).toISOString();
}
