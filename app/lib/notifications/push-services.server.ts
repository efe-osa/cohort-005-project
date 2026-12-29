import { createECDH } from "node:crypto";
import { generateRequestDetails, getVapidHeaders } from "web-push";

// The only file that talks to the push services: Google's, Mozilla's, Apple's
// and Microsoft's. Which one is up to the browser.

const SETTINGS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"] as const;

export function missingPushSettings(): string[] {
  return SETTINGS.filter((name) => !process.env[name]);
}

/** The keys if they can't sign a push, such as after a bad paste. */
export function invalidPushSettings(): string[] {
  const keys = pushKeys();
  if (!keys || isPair(keys)) return [];
  return ["VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, which don't make a pair"];
}

/** Stricter than Node, which skips characters that a key can't hold. */
const URL_SAFE_BASE64 = /^[A-Za-z0-9_-]+$/;

function isPair({ publicKey, privateKey }: PushKeys) {
  // web-push doesn't check this either, and the services would reject the push.
  if (![publicKey, privateKey].every((key) => URL_SAFE_BASE64.test(key))) {
    return false;
  }
  const secret = Buffer.from(privateKey, "base64url");
  if (secret.length !== 32) return false;
  const pair = createECDH("prime256v1");
  try {
    pair.setPrivateKey(secret);
  } catch {
    return false;
  }
  return pair.getPublicKey().equals(Buffer.from(publicKey, "base64url"));
}

type PushKeys = NonNullable<ReturnType<typeof pushKeys>>;

/** Null if push isn't set up here. */
export function pushKeys() {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  return publicKey && privateKey ? { publicKey, privateKey } : null;
}

const HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com"];
const DOMAINS = [".push.apple.com", ".notify.windows.com"];

/**
 * Whether an address belongs to a push service. Browsers tell us where to send
 * their pushes, so without this anyone could make the server call any address.
 */
export function isPushAddress(address: string) {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname, port, username, password } = new URL(address);
  return (
    protocol === "https:" &&
    !port &&
    !username &&
    !password &&
    (HOSTS.includes(hostname) ||
      DOMAINS.some((domain) => hostname.endsWith(domain)))
  );
}

/**
 * What to call the service behind an address. Apple's and Microsoft's have
 * several hosts that work and break together.
 */
export function serviceOf(address: string) {
  const { hostname } = new URL(address);
  const domain = DOMAINS.find((domain) => hostname.endsWith(domain));
  return domain ? domain.slice(1) : hostname;
}

/** What the browser shows. `public/push-sw.js` reads this. */
export type PushMessage = { event: string; title: string; body: string };

const REPOSITORY = "https://github.com/efe-osa/cohort-005-project";

/** How a push service reaches us about a problem. It must be an https address. */
function contactAddress() {
  const site = process.env.APP_URL;
  return site?.startsWith("https://") ? site : REPOSITORY;
}

export type PushResult =
  /** The service has it. The browser may not have shown it yet. */
  | { outcome: "accepted" }
  /** The service no longer knows this browser. */
  | { outcome: "forgotten"; reason: string }
  /**
   * Down, silent or busy, or our own key can't sign, which a restart with the
   * right one mends. `retryAfter` is when the service asked us to come back.
   */
  | { outcome: "unavailable"; reason: string; retryAfter: Date | null }
  /** Something is wrong with our key or with the push itself. */
  | { outcome: "rejected"; reason: string }
  /** It never left: the browser gave us an address or keys that don't work. */
  | { outcome: "not-sent"; reason: string };

/** Sends one push. A service that takes over 10 seconds is unavailable. */
export async function sendPush(
  to: Address,
  message: PushMessage,
  options: {
    keys: PushKeys;
    /** How long the service keeps it for a browser it can't reach. */
    secondsLeft: number;
    now: Date;
  }
): Promise<PushResult> {
  let request: { headers: Headers; body: Uint8Array<ArrayBuffer> | null };
  try {
    request = writeRequest(to, message, options);
  } catch (error) {
    return { outcome: "not-sent", reason: nameOf(error) };
  }
  // Apart from the rest, because if this fails it's our fault, not the
  // browser's, and it fails for every push.
  try {
    request.headers.set("Authorization", sign(to, options.keys));
  } catch {
    const reason = "couldn't sign it, so check the VAPID keys and APP_URL";
    return { outcome: "unavailable", reason, retryAfter: null };
  }

  let response: Response;
  try {
    response = await fetch(to.endpoint, {
      ...request,
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
  } catch (error) {
    return { outcome: "unavailable", reason: nameOf(error), retryAfter: null };
  }

  const { ok, status, headers } = response;
  const reason = String(status);
  if (ok) return { outcome: "accepted" };
  if (status === 404 || status === 410) return { outcome: "forgotten", reason };
  if (status === 408 || status === 429 || status >= 500) {
    const retryAfter = readRetryAfter(headers.get("Retry-After"), options.now);
    return { outcome: "unavailable", reason, retryAfter };
  }
  return { outcome: "rejected", reason };
}

function nameOf(error: unknown) {
  return error instanceof Error ? error.name : "unknown error";
}

/** The header holds a number of seconds or a date. */
function readRetryAfter(value: string | null, now: Date) {
  if (value === null) return null;
  const time = /^\d+$/.test(value)
    ? now.getTime() + Number(value) * 1000
    : Date.parse(value);
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? null : date;
}

type Address = { endpoint: string; p256dh: string; auth: string };

function writeRequest(
  to: Address,
  message: PushMessage,
  { secondsLeft }: { secondsLeft: number }
) {
  if (!isPushAddress(to.endpoint)) throw new Error("Not a push service");

  // The library encrypts. `fetch` sends, because the library's own
  // time limit doesn't cover an answer that starts and never ends.
  const { headers, body } = generateRequestDetails(
    { endpoint: to.endpoint, keys: { p256dh: to.p256dh, auth: to.auth } },
    JSON.stringify(message),
    {
      TTL: secondsLeft,
      // A repeat takes the place of the first if that is still waiting.
      topic: message.event,
    }
  );
  // `fetch` works out the length itself.
  const sent = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (name !== "Content-Length") sent.set(name, String(value));
  }

  return { headers: sent, body: body && new Uint8Array(body) };
}

/** Shows the service that the push is from us. */
function sign(to: Address, { publicKey, privateKey }: PushKeys) {
  return getVapidHeaders(
    new URL(to.endpoint).origin,
    contactAddress(),
    publicKey,
    privateKey,
    "aes128gcm"
  ).Authorization;
}
