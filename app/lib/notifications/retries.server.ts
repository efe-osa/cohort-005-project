const SHORTEST_GAP_MS = 30_000;
const LONGEST_GAP_MS = 10 * 60_000;

// Knock remembers an idempotency key for 24 hours, so a repeat after that could
// create a second Notification. A minute less, so a slow last try isn't late.
const RETRY_FOR_MS = (24 * 60 - 1) * 60_000;

/** When to stop trying something that was first tried at `firstTriedAt`. */
export function givesUpAt(firstTriedAt: string) {
  return new Date(Date.parse(firstTriedAt) + RETRY_FOR_MS);
}

/**
 * How long to wait after a try made at `now`, in milliseconds. It's as long as
 * we have been trying already, so it doubles each time, up to 10 minutes.
 */
export function gapAfter(firstTriedAt: string, now: Date) {
  const tryingForMs = now.getTime() - Date.parse(firstTriedAt);
  return Math.min(Math.max(tryingForMs, SHORTEST_GAP_MS), LONGEST_GAP_MS);
}

/**
 * When to try again if the try being made at `now` fails. The last answer is
 * the time to give up.
 */
export function nextTryAfter(
  firstTriedAt: string,
  now: Date,
  /** When the other side asked us to come back, if it did. */
  notBefore: Date | null = null
) {
  const gap = gapAfter(firstTriedAt, now);
  return new Date(
    Math.min(
      Math.max(now.getTime() + gap, notBefore?.getTime() ?? 0),
      givesUpAt(firstTriedAt).getTime()
    )
  );
}
