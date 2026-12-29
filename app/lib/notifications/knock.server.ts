import Knock from "@knocklabs/node";
import { z } from "zod";
import { errorName } from "./errors.server";
import { missingSettings } from "./settings.server";

// The only file that talks to Knock.

// The account is in the EU, and the SDK's default is the US address.
const KNOCK_URL = "https://api.eu.knock.app";

export function missingKnockSettings() {
  return missingSettings(["KNOCK_API_KEY", "KNOCK_FEED_CHANNEL_ID"]);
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

    /**
     * The event ids of the messages a workflow sent that never arrived, newest
     * first. Goes back 30 days, and includes those of anyone else who uses the
     * same environment.
     */
    async *undelivered(workflow: string) {
      const messages = client.messages.list(
        {
          source: workflow,
          // Knock has stopped trying. "delivery_attempted" may still get there.
          status: ["undelivered", "bounced"],
          page_size: 50,
        },
        // Covers every page.
        { signal: AbortSignal.timeout(10_000) }
      );
      for await (const { data } of messages) {
        if (typeof data?.event_id === "string") yield data.event_id;
      }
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

    /**
     * Deletes someone's feed, address and messages. It can take Knock 10 minutes
     * to finish. Does nothing if Knock doesn't have them, but an event sent to
     * them later creates them again.
     */
    async deletePerson(knockId: string) {
      try {
        await client.users.delete(knockId, {
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        if (!(error instanceof Knock.NotFoundError)) throw error;
      }
    },
  };
}

export type KnockConnection = NonNullable<ReturnType<typeof connectToKnock>>;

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

/**
 * Why Knock refused an event outright, or null if it only failed to take it.
 * Trying again won't help until someone changes something. Events refused for
 * the same reason get the same answer.
 */
export function rejectionBy(error: unknown, workflow: string) {
  if (!(error instanceof Knock.APIError) || error.status === undefined) {
    return null;
  }
  const { status } = error;
  // These ask us to try again: a timeout, a clash and a rate limit.
  if (status < 400 || status >= 500 || [408, 409, 429].includes(status)) {
    return null;
  }
  // Our key was refused, so it isn't about this workflow.
  const what = status === 401 || status === 403 ? "everything" : workflow;
  return `${what}: ${describeKnockError(error)}`;
}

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
  return errorName(error);
}
