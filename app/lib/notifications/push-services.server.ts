import { generateRequestDetails } from "web-push";

// The only file that talks to the push services: Google's, Mozilla's, Apple's
// and Microsoft's. Which one is up to the browser.

const SETTINGS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"] as const;

export function missingPushSettings(): string[] {
  return SETTINGS.filter((name) => !process.env[name]);
}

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

/** What the browser shows. `public/push-sw.js` reads this. */
export type PushMessage = { event: string; title: string; body: string };

const REPOSITORY = "https://github.com/efe-osa/cohort-005-project";

/** How a push service reaches us about a problem. It must be an https address. */
function contactAddress() {
  const site = process.env.APP_URL;
  return site?.startsWith("https://") ? site : REPOSITORY;
}

/**
 * Sends one push and gives back the service's answer, whatever it is. Throws if
 * there is none within 10 seconds. A 201 means accepted, not shown.
 */
export async function sendPush(
  to: { endpoint: string; p256dh: string; auth: string },
  message: PushMessage,
  {
    keys,
    secondsLeft,
  }: {
    keys: NonNullable<ReturnType<typeof pushKeys>>;
    /** How long the service keeps it for a browser it can't reach. */
    secondsLeft: number;
  }
) {
  if (!isPushAddress(to.endpoint)) throw new Error("Not a push service");

  // The library encrypts and signs. `fetch` sends, because the library's own
  // time limit doesn't cover an answer that starts and never ends.
  const { headers, body } = generateRequestDetails(
    { endpoint: to.endpoint, keys: { p256dh: to.p256dh, auth: to.auth } },
    JSON.stringify(message),
    {
      TTL: secondsLeft,
      // A repeat takes the place of the first if that is still waiting.
      topic: message.event,
      vapidDetails: { subject: contactAddress(), ...keys },
    }
  );
  // `fetch` works out the length itself.
  const sent = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (name !== "Content-Length") sent.set(name, String(value));
  }

  const response = await fetch(to.endpoint, {
    method: "POST",
    headers: sent,
    body: body && new Uint8Array(body),
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  return response;
}
