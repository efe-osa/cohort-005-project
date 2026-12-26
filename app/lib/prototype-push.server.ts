// PROTOTYPE, throwaway. Do not merge or promote: rewrite it properly instead.
//
// Question: can Cadence send push itself, with its own VAPID keys and no
// Firebase, while Knock keeps the feed? And does push stay with one person when
// people sign out or switch user in the same browser?
//
// State lives in memory: restarting the server forgets who has push on.
import { randomUUID } from "node:crypto";
import { createCookie } from "react-router";
import { sendNotification, WebPushError, type PushSubscription } from "web-push";
import { getCurrentUserId } from "~/lib/session";
import { markSeenByEvent, sendOne } from "~/lib/prototype-knock.server";

interface Browser { owner: number | null; sub: PushSubscription | null; wants: Set<number> }
interface Store { browsers: Map<string, Browser>; events: Map<string, { userId: number; to: string }>; log: string[] }
const store: Store = ((globalThis as { prototypePush?: Store }).prototypePush ??= { browsers: new Map(), events: new Map(), log: [] } satisfies Store);

export const browserCookie = createCookie("prototype_browser", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 31536000 });
export const publicKey = process.env.VAPID_PUBLIC_KEY ?? "";
const log = (line: string) => { store.log.push(line); console.log(`[push] ${line}`); };

async function browserOf(request: Request) {
  const id = (await browserCookie.parse(request.headers.get("Cookie"))) as string | null;
  return id ? store.browsers.get(id) : undefined;
}

export async function readState(request: Request) {
  const userId = await getCurrentUserId(request);
  let browser = await browserOf(request);
  let cookie: string | undefined;
  if (!browser) {
    const id = randomUUID();
    browser = { owner: null, sub: null, wants: new Set() };
    store.browsers.set(id, browser);
    cookie = await browserCookie.serialize(id);
  }
  return {
    cookie,
    state: {
      userId, publicKey,
      wants: userId !== null && browser.wants.has(userId),
      endpoint: browser.owner === userId ? (browser.sub?.endpoint ?? null) : null,
      log: store.log.slice(-6),
    },
  };
}

export async function turnOn(request: Request, userId: number, sub: PushSubscription) {
  const browser = await browserOf(request);
  if (!browser) throw new Response("No browser id", { status: 400 });
  browser.owner = userId; browser.sub = sub; browser.wants.add(userId);
  log(`on for ${userId}, via ${new URL(sub.endpoint).host}`);
}

export async function turnOff(request: Request, userId: number) {
  (await browserOf(request))?.wants.delete(userId);
  await unlink(request, "turned off");
}

/** Stops pushes to this browser but remembers who had them on. */
export async function unlink(request: Request, why: string) {
  const browser = await browserOf(request);
  if (!browser?.sub) return;
  log(`unlinked ${browser.owner}: ${why}`);
  browser.sub = null; browser.owner = null;
}

export async function sendPushed(userId: number) {
  const event = randomUUID();
  const { title, body, to } = await sendOne(userId, event); // Knock: the feed entry
  store.events.set(event, { userId, to });
  const targets = [...store.browsers.values()].filter((b) => b.owner === userId && b.sub);
  const results: number[] = [];
  for (const b of targets) {
    try {
      const r = await sendNotification(b.sub!, JSON.stringify({ title, body, event }), {
        TTL: 3 * 24 * 60 * 60,
        vapidDetails: { subject: "https://example.com", publicKey, privateKey: process.env.VAPID_PRIVATE_KEY ?? "" },
      });
      results.push(r.statusCode);
      log(`sent to ${userId}: ${r.statusCode}`);
    } catch (error) {
      const status = error instanceof WebPushError ? error.statusCode : 0;
      results.push(status);
      log(`failed for ${userId}: ${status || error}`);
      if (status === 404 || status === 410) { b.sub = null; b.owner = null; }
    }
  }
  if (targets.length === 0) log(`nobody to push for ${userId}`);
  return { event, results };
}

/** Only the recipient can mark it seen. Returns where the push leads. */
export async function openEvent(request: Request, event: string) {
  const userId = await getCurrentUserId(request);
  const found = store.events.get(event);
  if (userId === null || !found || found.userId !== userId) {
    await unlink(request, "push used by someone else");
    return { userId, to: null };
  }
  const started = performance.now();
  await markSeenByEvent(userId, event);
  log(`seen by ${userId} in ${Math.round(performance.now() - started)}ms`);
  return { userId, to: found.to };
}
