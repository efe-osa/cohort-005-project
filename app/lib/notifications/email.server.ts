import { z } from "zod";
import { EmailType } from "~/db/schema";
import type { OutboxEvent } from "./outbox.server";

// The refund emails: who may get one, and what is logged about the rest. Their
// text is written in `refunds.server.ts` and saved in the outbox.

/** The one workflow at Knock that sends every refund email. */
export const EMAIL_WORKFLOW = "refund-email";

const contentSchema = z.object({
  refund_request_id: z.number(),
  subject: z.string(),
  text: z.string(),
  link: z.string(),
});

/** What an email saves in the outbox, and what its workflow's template uses. */
export type EmailContent = z.infer<typeof contentSchema>;

/** Not for one that was skipped, which keeps only its Refund Request. */
export function emailContentOf(event: OutboxEvent): EmailContent {
  return contentSchema.parse(event.payload);
}

const DEVELOPMENT_URL = "http://localhost:5173";

/**
 * Null if the setting is missing or isn't a web address. Being readable isn't
 * enough: "localhost:3000" is read as a scheme, and no link can be made from it.
 */
function siteAddress() {
  const { APP_URL } = process.env;
  if (!APP_URL || !URL.canParse(APP_URL)) return null;
  const site = new URL(APP_URL);
  return ["https:", "http:"].includes(site.protocol) ? site : null;
}

/** Cadence's own address, for links that are opened from outside it. */
export function absoluteUrl(path: string) {
  return new URL(path, siteAddress() ?? DEVELOPMENT_URL).href;
}

/** What production can't send email without. */
export function missingEmailSettings() {
  return process.env.APP_URL ? [] : ["APP_URL"];
}

/** Production is on https, unless its build is run on a developer's computer. */
export function invalidEmailSettings() {
  if (!process.env.APP_URL) return [];
  const site = siteAddress();
  return site?.protocol === "https:" || site?.hostname === "localhost"
    ? []
    : ["APP_URL, which must start with https://"];
}

export function isEmail(type: string): type is EmailType {
  return Object.values<string>(EmailType).includes(type);
}

/**
 * Whether real email may go to this address. If the setting is missing it may
 * not, and "everyone" counts only in production.
 */
export function mayReceiveEmail(address: string) {
  const allowed = (process.env.REFUND_EMAIL_ADDRESSES ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase());
  if (allowed.includes("everyone") && !import.meta.env.DEV) return true;
  return allowed.includes(address.toLowerCase());
}

/** Logs an email that won't be sent. Only development shows what it said. */
export function logUnsentEmail(event: OutboxEvent, why: string) {
  const { refund_request_id, subject, text, link } = emailContentOf(event);
  console.log(
    `[email] Not sent, because ${why}: ${event.type} for Refund Request ${refund_request_id}`
  );
  if (import.meta.env.DEV) {
    console.log(
      `[email] to=${event.emailAddress} subject=${subject}\n${text}\n\n${link}\n\n— The Cadence team`
    );
  }
}
