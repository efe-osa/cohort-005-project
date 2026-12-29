import { afterEach, vi } from "vitest";
import { z } from "zod";

// Stands in for Resend at the network, as documented at
// https://resend.com/docs/api-reference/emails/send-email. Only alerts to the
// developer go to it directly: refund emails go through Knock.

const URL_OF_EMAILS = "https://api.resend.com/emails";
const API_KEY = "re_test_fake";

const emailSchema = z.object({
  from: z.string(),
  to: z.string(),
  subject: z.string(),
  text: z.string(),
});

// Importing this file is enough to have everything put back.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/**
 * Replaces `fetch` for Resend alone, so it works beside `useFakeKnock()`, and
 * sets what alerts need. Alerts are emailed only in production: use
 * `vi.stubEnv("DEV", false)`.
 */
export function useFakeResend() {
  const accepted = new Map<string, string>();
  const resend = {
    /**
     * `down` answers 503, `refuses` answers 403, and `accepts-then-breaks` sends
     * the email, but its answer never arrives.
     */
    state: "up" as "up" | "down" | "refuses" | "accepts-then-breaks",
    /** Every email sent. A repeat with the same key isn't one. */
    emails: [] as z.infer<typeof emailSchema>[],
    /** How often it was asked to send one, whatever it answered. */
    requests: 0,
  };

  const otherFetch = globalThis.fetch;

  async function answer(request: Request) {
    resend.requests += 1;
    if (request.headers.get("Authorization") !== `Bearer ${API_KEY}`) {
      return failure(401, "validation_error");
    }
    if (resend.state === "down") return failure(503, "service_unavailable");
    // It names the only address allowed, as Resend does without a domain.
    if (resend.state === "refuses") return failure(403, "validation_error");

    const body = await request.text();
    const key = request.headers.get("Idempotency-Key");
    const earlier = key === null ? undefined : accepted.get(key);
    if (earlier !== undefined && earlier !== body) {
      return failure(409, "invalid_idempotent_request");
    }
    if (earlier === undefined) {
      resend.emails.push(emailSchema.parse(JSON.parse(body)));
      if (key !== null) accepted.set(key, body);
    }
    if (resend.state === "accepts-then-breaks") {
      throw new TypeError("fetch failed");
    }
    return Response.json({ id: crypto.randomUUID() });
  }

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return request.url === URL_OF_EMAILS
        ? answer(request)
        : otherFetch(input, init);
    }
  );

  vi.stubEnv("RESEND_API_KEY", API_KEY);
  vi.stubEnv("ALERT_EMAIL_ADDRESS", "developer@example.org");

  return resend;
}

function failure(statusCode: number, name: string) {
  const message = "You can only send to owner@example.org.";
  return Response.json({ statusCode, name, message }, { status: statusCode });
}
