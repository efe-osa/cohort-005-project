import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, vi } from "vitest";
import { z } from "zod";

// Stands in for Knock at the network, so the real SDK runs against it. It copies
// what Knock was seen or is documented to do, including the parts that hurt:
// see "Knock" in the Notifications spec (#29).

const ORIGIN = "https://api.eu.knock.app";
const API_KEY = "sk_test_fake";
const FEED_CHANNEL_ID = "11111111-2222-3333-4444-555555555555";

const triggerSchema = z.object({
  recipients: z.array(z.union([z.string(), z.record(z.unknown())])),
  data: z.record(z.unknown()).optional(),
});
const batchSchema = z.object({ message_ids: z.array(z.string()) });

const WORKFLOWS = path.resolve(import.meta.dirname, "../../knock/workflows");
const workflowSchema = z.object({
  steps: z.array(z.object({ channel_type: z.string() })),
});

/** The channels a workflow in this repo sends to, or null if there isn't one. */
function channelsOf(workflow: string) {
  const file = path.join(WORKFLOWS, workflow, "workflow.json");
  if (!existsSync(file)) return null;
  const { steps } = workflowSchema.parse(
    JSON.parse(readFileSync(file, "utf8"))
  );
  return steps.map((step) => step.channel_type);
}

type Message = {
  id: string;
  /** Such as "in_app_feed" or "email". */
  channel: string;
  recipient: string;
  workflow: string;
  data: Record<string, unknown>;
  insertedAt: string;
  seenAt: string | null;
  /** Whether it is still in the log of messages. */
  inLog: boolean;
  /** How its delivery went, such as "sent" or "bounced". */
  status: string;
};

type Trigger = {
  workflow: string;
  idempotencyKey: string | null;
  recipients: unknown[];
  data: Record<string, unknown>;
};

// Importing this file is enough to have everything put back.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/**
 * Replaces `fetch` with a fake Knock, and sets the keys Cadence needs to use
 * it. Call it in `beforeEach`.
 */
export function useFakeKnock() {
  const messages: Message[] = [];
  const people = new Set<string>();
  const accepted = new Map<string, { body: string; response: unknown }>();
  let waiting: (() => void)[] = [];
  let lastMessage = 0;

  const knock = {
    /**
     * `down` answers 503, and `silent` never answers. `accepts-then-breaks` does
     * what it was asked, but the answer never arrives. `stalls` does it too, but
     * the answer starts and never ends.
     */
    state: "up" as "up" | "down" | "silent" | "accepts-then-breaks" | "stalls",
    /** A person whose triggers get no answer, whatever the state. */
    silentAbout: null as string | null,
    /** A workflow whose triggers are refused with a 422, whatever the state. */
    refuses: null as string | null,
    /** Answers every trigger with a 429. */
    rateLimits: false,
    /** Breaks off every request still waiting for an answer. */
    hangUp() {
      for (const breakOff of waiting) breakOff();
      waiting = [];
    },
    /** Knock remembers an idempotency key for only 24 hours. */
    forgetKeys: () => accepted.clear(),
    /** Whether it holds anything about someone: a profile, or messages to them. */
    knows: (recipient: string) =>
      people.has(recipient) ||
      messages.some((message) => message.recipient === recipient),
    /** Its log of messages goes back only 30 days. Feeds keep theirs. */
    forgetMessages() {
      for (const message of messages) message.inLog = false;
    },
    /** Every trigger received while it was up, repeats included. */
    triggers: [] as Trigger[],
    /** The body of every request received, as it was sent. */
    sent: [] as string[],
    /**
     * Refuse someone's sixth feed read in a second, as Knock does. Off by
     * default, because tests read much faster than people do.
     */
    limitsReads: false,
    /** Puts something straight into a feed, or another channel, as if it had been sent earlier. */
    deliver(
      recipient: string,
      workflow: string,
      data: Record<string, unknown>,
      channel = "in_app_feed"
    ) {
      people.add(recipient);
      messages.unshift({
        id: `message_${++lastMessage}`,
        channel,
        recipient,
        workflow,
        data,
        insertedAt: new Date().toISOString(),
        seenAt: null,
        inLog: true,
        status: "sent",
      });
    },
    /**
     * Sets how the delivery of every email so far went, or only of those about
     * one Refund Request. A real bounce can come long after the email was sent.
     */
    setEmailStatus(
      status: "delivered" | "delivery_attempted" | "undelivered" | "bounced",
      refundRequestId?: number
    ) {
      for (const message of messages) {
        if (message.channel !== "email") continue;
        const about = message.data.refund_request_id;
        if (refundRequestId !== undefined && about !== refundRequestId)
          continue;
        message.status = status;
      }
    },
  };

  const reads: { recipient: string; at: number }[] = [];

  /** Tier 2: 5 a second for each person. */
  function overLimit(recipient: string) {
    const now = Date.now();
    const recent = reads.filter(
      (read) => read.recipient === recipient && now - read.at < 1_000
    );
    reads.push({ recipient, at: now });
    return knock.limitsReads && recent.length >= 5;
  }

  function neverAnswer(signal: AbortSignal | null | undefined) {
    return new Promise<Response>((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason));
      waiting.push(() => reject(new TypeError("fetch failed")));
    });
  }

  function trigger(workflow: string, body: string, key: string | null) {
    const { recipients, data = {} } = triggerSchema.parse(JSON.parse(body));
    knock.triggers.push({ workflow, idempotencyKey: key, recipients, data });

    if (knock.rateLimits) return failure(429, "rate_limit_exceeded");
    if (knock.refuses === workflow) return failure(422, "invalid_params");

    const earlier = key === null ? undefined : accepted.get(key);
    if (earlier) {
      return earlier.body === body
        ? json(earlier.response, 200, { "idempotent-replayed": "true" })
        : failure(400, "idempotency_key_reused");
    }

    const channels = channelsOf(workflow);
    if (!channels) return failure(404, "resource_missing");

    const ids: string[] = [];
    for (const recipient of recipients) {
      if (typeof recipient === "string") {
        // Someone Knock has never seen is dropped without an error.
        if (people.has(recipient)) ids.push(recipient);
      } else if (typeof recipient.id === "string") {
        ids.push(recipient.id);
      } else {
        return failure(422, "invalid_params");
      }
    }

    for (const id of ids) {
      for (const channel of channels) {
        knock.deliver(id, workflow, data, channel);
      }
    }
    const response = { workflow_run_id: crypto.randomUUID() };
    if (key !== null) accepted.set(key, { body, response });
    return json(response);
  }

  function feed(recipient: string, search: URLSearchParams) {
    if (overLimit(recipient)) return failure(429, "rate_limit_exceeded");
    const wanted = z
      .record(z.unknown())
      .parse(JSON.parse(search.get("trigger_data") ?? "{}"));
    const matching = messages.filter(
      (message) =>
        message.recipient === recipient &&
        message.channel === "in_app_feed" &&
        (search.get("status") !== "unseen" || message.seenAt === null) &&
        Object.entries(wanted).every(([k, v]) => message.data[k] === v)
    );
    const size = Number(search.get("page_size") ?? 50);
    const after = search.get("after");
    const start = after
      ? matching.findIndex((message) => message.id === after) + 1
      : 0;
    const page = matching.slice(start, start + size);
    return json({
      entries: page.map((message) => ({
        __typename: "FeedItem",
        id: message.id,
        activities: [],
        actors: [],
        blocks: [],
        data: message.data,
        inserted_at: message.insertedAt,
        seen_at: message.seenAt,
        source: { __typename: "Workflow", key: message.workflow },
        tenant: null,
      })),
      meta: {
        total_count: matching.length,
        unread_count: matching.length,
        unseen_count: matching.filter(({ seenAt }) => seenAt === null).length,
      },
      page_info: {
        after: start + size < matching.length ? page.at(-1)?.id : null,
        before: null,
        page_size: size,
      },
    });
  }

  function log(search: URLSearchParams) {
    const wanted = z
      .record(z.unknown())
      .parse(JSON.parse(search.get("trigger_data") ?? "{}"));
    const statuses = search.getAll("status[]");
    const source = search.get("source");
    const matching = messages.filter(
      (message) =>
        message.inLog &&
        (statuses.length === 0 || statuses.includes(message.status)) &&
        (source === null || message.workflow === source) &&
        Object.entries(wanted).every(([k, v]) => message.data[k] === v)
    );
    const size = Number(search.get("page_size") ?? 50);
    const after = search.get("after");
    const start = after ? matching.findIndex(({ id }) => id === after) + 1 : 0;
    const page = matching.slice(start, start + size);
    return json({
      items: page.map((message) => ({
        __typename: "Message",
        id: message.id,
        recipient: message.recipient,
        data: message.data,
        inserted_at: message.insertedAt,
        source: { __typename: "Workflow", key: message.workflow },
        status: message.status,
      })),
      page_info: {
        after: start + size < matching.length ? page.at(-1)?.id : null,
        before: null,
        page_size: size,
      },
    });
  }

  function markSeen(body: string) {
    const { message_ids } = batchSchema.parse(JSON.parse(body));
    // Knock documents no maximum. 50 is the most it was tried with.
    if (message_ids.length > 50) return failure(422, "invalid_params");
    const marked = messages.filter(({ id }) => message_ids.includes(id));
    for (const message of marked) message.seenAt ??= new Date().toISOString();
    return json(marked.map(({ id }) => ({ __typename: "Message", id })));
  }

  /** Takes their feed and their emails too. Real ones can take 10 minutes. */
  function deletePerson(recipient: string) {
    // Knock doesn't document this case, so the fake does what's hardest on us.
    if (!knock.knows(recipient)) return failure(404, "resource_missing");
    people.delete(recipient);
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].recipient === recipient) messages.splice(i, 1);
    }
    return new Response(null, { status: 204 });
  }

  const realFetch = globalThis.fetch;

  async function answer(input: RequestInfo | URL, init?: RequestInit) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    // Anywhere else, including Knock's US address, is a real service.
    if (url.origin !== ORIGIN) return realFetch(input, init);

    if (knock.state === "silent") return neverAnswer(init?.signal);
    if (knock.state === "down") return failure(503, "service_unavailable");
    if (request.headers.get("Authorization") !== `Bearer ${API_KEY}`) {
      return failure(401, "api_key_invalid");
    }

    const body = await request.text();
    if (body) knock.sent.push(body);
    if (knock.silentAbout !== null && body.includes(knock.silentAbout)) {
      return neverAnswer(init?.signal);
    }

    const triggered = /^\/v1\/workflows\/([^/]+)\/trigger$/.exec(url.pathname);
    if (request.method === "POST" && triggered) {
      return trigger(
        triggered[1],
        body,
        request.headers.get("Idempotency-Key")
      );
    }
    const read = /^\/v1\/users\/([^/]+)\/feeds\/([^/]+)$/.exec(url.pathname);
    if (request.method === "GET" && read && read[2] === FEED_CHANNEL_ID) {
      return feed(read[1], url.searchParams);
    }
    const person = /^\/v1\/users\/([^/]+)$/.exec(url.pathname);
    if (request.method === "DELETE" && person) return deletePerson(person[1]);
    if (request.method === "GET" && url.pathname === "/v1/messages") {
      return log(url.searchParams);
    }
    if (
      request.method === "POST" &&
      url.pathname === "/v1/messages/batch/seen"
    ) {
      return markSeen(body);
    }
    return failure(404, "resource_missing");
  }

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await answer(input, init);
      if (knock.state === "stalls") return neverEnds(response, init?.signal);
      if (knock.state !== "accepts-then-breaks") return response;
      throw new TypeError("fetch failed");
    }
  );

  vi.stubEnv("KNOCK_API_KEY", API_KEY);
  vi.stubEnv("KNOCK_FEED_CHANNEL_ID", FEED_CHANNEL_ID);

  return knock;
}

function json(body: unknown, status = 200, headers?: Record<string, string>) {
  return Response.json(body, { status, headers });
}

function failure(status: number, code: string) {
  return json({ code, message: code, status, type: "fake" }, status);
}

/** The same answer, with a body that never arrives. */
function neverEnds(response: Response, signal: AbortSignal | null | undefined) {
  const body = new ReadableStream({
    start(controller) {
      signal?.addEventListener("abort", () => controller.error(signal.reason));
    },
  });
  return new Response(body, response);
}
