import Knock from "@knocklabs/node";
import { z } from "zod";

// The only file that talks to Knock.

// The account is in the EU, and the SDK's default is the US address.
const KNOCK_URL = "https://api.eu.knock.app";

const SETTINGS = ["KNOCK_API_KEY", "KNOCK_FEED_CHANNEL_ID"] as const;

export function missingKnockSettings(): string[] {
  return SETTINGS.filter((name) => !process.env[name]);
}

/** Null if Knock isn't set up here. */
export function connectToKnock() {
  const apiKey = process.env.KNOCK_API_KEY;
  const feedChannelId = process.env.KNOCK_FEED_CHANNEL_ID;
  if (!apiKey || !feedChannelId) return null;

  // No retries by the SDK: the job does its own, and a page can't wait for them.
  const client = new Knock({ apiKey, baseURL: KNOCK_URL, maxRetries: 0 });

  return {
    /**
     * Hands an event to Knock. Repeating it is safe for 24 hours, as long as
     * everything passed here is the same each time.
     */
    async send(event: {
      id: string;
      workflow: string;
      recipients: string[];
      /** For an email, which has one recipient. Null keeps Knock from it. */
      emailAddress: string | null;
      payload: Record<string, string | number>;
    }) {
      await client.workflows.trigger(
        event.workflow,
        {
          // Never bare ids: Knock drops any it hasn't seen, without an error.
          recipients: event.recipients.map((id) => ({
            id,
            ...(event.emailAddress !== null && { email: event.emailAddress }),
          })),
          data: { ...event.payload, event_id: event.id },
        },
        // Unlike the SDK's own timeout, this covers reading the body too.
        { idempotencyKey: event.id, signal: AbortSignal.timeout(10_000) }
      );
    },

    /**
     * Whether Knock's log of messages has this event. The log includes emails,
     * which no feed does, but goes back only 30 days.
     */
    async hasLogged(eventId: string) {
      const { items } = await client.messages.list(
        { trigger_data: JSON.stringify({ event_id: eventId }), page_size: 1 },
        { signal: AbortSignal.timeout(10_000) }
      );
      return items.length > 0;
    },

    /** One page of someone's feed, newest first. */
    async readFeed(
      knockId: string,
      query: {
        limit: number;
        after?: string;
        unseenOnly?: boolean;
        /** What was sent with the event. Knock compares top-level values only. */
        having?: Record<string, string>;
        signal: AbortSignal;
      }
    ) {
      const response = await client.users.feeds
        .listItems(
          knockId,
          feedChannelId,
          {
            page_size: query.limit,
            ...(query.after !== undefined && { after: query.after }),
            ...(query.unseenOnly && { status: "unseen" }),
            ...(query.having && {
              trigger_data: JSON.stringify(query.having),
            }),
          },
          { signal: query.signal }
        )
        // The SDK's page leaves out `meta`, which has the count.
        .asResponse();
      return feedSchema.parse(await response.json());
    },

    /**
     * Knock marks anyone's, so only pass ids that came from the person's own
     * feed, 50 at most. The batch call has a far higher rate limit than the
     * single one.
     */
    async markSeen(messageIds: string[]) {
      await client.messages.batch.markAsSeen(
        { message_ids: messageIds },
        { timeout: 5_000 }
      );
    },
  };
}

const feedSchema = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      data: z.record(z.unknown()).nullable(),
      inserted_at: z.string(),
      seen_at: z.string().nullish(),
      source: z.object({ key: z.string() }),
    })
  ),
  meta: z.object({ unseen_count: z.number() }),
  page_info: z.object({ after: z.string().nullable() }),
});

/** Safe to log: Knock's messages can repeat what was sent to it. */
export function describeKnockError(error: unknown) {
  // Only our own time limits break off a request.
  if (error instanceof Knock.APIUserAbortError) return "no answer in time";
  if (error instanceof Knock.APIError) {
    // No answer: a timeout or a broken connection. The SDK wrote the message.
    if (error.status === undefined) return error.message;
    const body = z.object({ code: z.string() }).safeParse(error.error);
    return `${error.status} ${body.success ? body.data.code : "unknown"}`;
  }
  return error instanceof Error ? error.name : "unknown error";
}
