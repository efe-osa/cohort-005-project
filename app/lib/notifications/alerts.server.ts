import { asc, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "~/db";
import { developerAlerts } from "~/db/schema";
import { prepareOnce } from "./prepared.server";
import { givesUpAt, nextTryAfter } from "./retries.server";

// Tells the developer that something needs them. The only file that talks to
// Resend: alerts don't go through Knock, because Knock may be what's broken.

const RESEND_URL = "https://api.resend.com/emails";

/** Works without a domain, but only to the Resend account's own address. */
const DEFAULT_SENDER = "Cadence <onboarding@resend.dev>";

const SETTINGS = ["RESEND_API_KEY", "ALERT_EMAIL_ADDRESS"] as const;

export function missingAlertSettings(): string[] {
  return SETTINGS.filter((name) => !process.env[name]);
}

/** It must hold no names, addresses, amounts or reasons. */
export type Alert = { subject: string; text: string };

/**
 * Logs an alert, and in production leaves it for the job to email. Call it in
 * the transaction that records what it reports, so that neither is lost.
 */
export function raiseAlert(alert: Alert, now: Date) {
  console.warn(`[alert] ${alert.subject}\n${alert.text}`);
  if (import.meta.env.DEV) return;
  db.insert(developerAlerts)
    .values({ ...alert, nextTryAt: now.toISOString() })
    .run();
}

const dueAlerts = prepareOnce(() =>
  db
    .select()
    .from(developerAlerts)
    .where(lte(developerAlerts.nextTryAt, sql.placeholder("now")))
    .orderBy(asc(developerAlerts.nextTryAt))
    .limit(20)
    .prepare()
);

/** Emails the alerts that are due. Any that fail are tried again for a day. */
export async function sendAlerts(now: Date) {
  const due = dueAlerts().all({ now: now.toISOString() });
  await Promise.all(due.map((alert) => sendAlert(alert, now)));
}

async function sendAlert(
  alert: typeof developerAlerts.$inferSelect,
  now: Date
) {
  const isThisOne = eq(developerAlerts.id, alert.id);
  const firstTriedAt = alert.firstTriedAt ?? now.toISOString();
  // Resend, like Knock, remembers an idempotency key for 24 hours.
  if (now >= givesUpAt(firstTriedAt)) {
    console.error(`[alert] Gave up on emailing "${alert.subject}"`);
    db.delete(developerAlerts).where(isThisOne).run();
    return;
  }

  db.update(developerAlerts)
    .set({
      firstTriedAt,
      nextTryAt: nextTryAfter(firstTriedAt, now).toISOString(),
    })
    .where(isThisOne)
    .run();

  const problem = await email(alert);
  if (problem === null) {
    db.delete(developerAlerts).where(isThisOne).run();
  } else {
    console.error(`[alert] Couldn't email "${alert.subject}": ${problem}`);
  }
}

/** Null if Resend took it. Otherwise why not, without Resend's own message. */
async function email(alert: typeof developerAlerts.$inferSelect) {
  const missing = missingAlertSettings();
  if (missing.length > 0) return `missing ${missing.join(", ")}`;

  try {
    const response = await fetch(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": alert.id,
      },
      body: JSON.stringify({
        from: process.env.ALERT_EMAIL_FROM || DEFAULT_SENDER,
        to: process.env.ALERT_EMAIL_ADDRESS,
        subject: alert.subject,
        text: alert.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return null;
    const body = errorSchema.safeParse(await response.json().catch(() => null));
    return `${response.status} ${body.success ? body.data.name : "unknown"}`;
  } catch (error) {
    return error instanceof Error ? error.name : "unknown error";
  }
}

const errorSchema = z.object({ name: z.string() });
