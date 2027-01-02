import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto";
import { generateVAPIDKeys } from "web-push";
import { afterEach, vi } from "vitest";
import { z } from "zod";

// Stands in for the push services and for people's browsers. A push is read as
// a browser would read it, from the standards rather than from the library that
// made it: encryption is RFC 8291, and the headers are RFC 8030 and 8292.

const SERVICES = {
  google: "https://fcm.googleapis.com/fcm/send/",
  mozilla: "https://updates.push.services.mozilla.com/wpush/v2/",
  apple: "https://web.push.apple.com/",
  microsoft: "https://wns2-by3p.notify.windows.com/w/?token=",
};

const messageSchema = z.object({
  event: z.string(),
  title: z.string(),
  body: z.string(),
});

type Service = keyof typeof SERVICES;

type Received = z.infer<typeof messageSchema> & {
  /** How long the service keeps it for a browser that is closed, in seconds. */
  ttl: number;
  topic: string | null;
  /** Who the service may contact about it. */
  contact: string;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/**
 * Adds the push services to whatever `fetch` is now, and sets a pair of keys.
 * Call it in `beforeEach`, after `useFakeKnock`.
 */
export function useFakePush() {
  let publicKey: string;
  function changeKeys() {
    const keys = generateVAPIDKeys();
    publicKey = keys.publicKey;
    vi.stubEnv("VAPID_PUBLIC_KEY", keys.publicKey);
    vi.stubEnv("VAPID_PRIVATE_KEY", keys.privateKey);
  }
  changeKeys();

  const browsers = new Map<string, ReturnType<typeof makeBrowser>>();
  const push = {
    /** `silent` never answers. */
    state: "up" as "up" | "down" | "silent",
    /** What one service answers instead, whatever it's sent. */
    answers: {} as Partial<
      Record<Service, { status: number; headers?: Record<string, string> }>
    >,
    /** Replaces our keys. Browsers that subscribed before keep the old one. */
    changeKeys,
    /** The hosts of every request, whatever the answer. */
    requests: [] as string[],
    /** A browser that has subscribed with the current key. */
    newBrowser(service: Service = "google") {
      const browser = makeBrowser(service);
      browsers.set(browser.subscription.endpoint, browser);
      return browser;
    },
  };

  const otherFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const browser = browsers.get(url);
      if (!browser) return otherFetch(input, init);

      const request = new Request(input, init);
      push.requests.push(new URL(url).host);
      if (push.state === "down") return new Response(null, { status: 503 });
      if (push.state === "silent") {
        return new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
        });
      }
      const answer = push.answers[browser.service];
      if (answer) return new Response(null, answer);
      if (browser.forgotten) return new Response(null, { status: 410 });
      if (browser.rejected) return new Response(null, { status: 403 });

      const ttl = request.headers.get("TTL");
      const topic = request.headers.get("Topic");
      const sender = readSender(request, publicKey);
      if (!sender) return new Response(null, { status: 403 });
      // Mozilla allows only letters and digits, and everyone 32 at most.
      if (ttl === null || (topic && !/^[A-Za-z0-9]{1,32}$/.test(topic))) {
        return new Response(null, { status: 400 });
      }
      const body = Buffer.from(await request.arrayBuffer());
      if (body.length > 4096) return new Response(null, { status: 413 });

      browser.received.push({
        ...messageSchema.parse(JSON.parse(browser.decrypt(body))),
        ttl: Number(ttl),
        topic,
        contact: sender.contact,
      });
      return new Response(null, { status: 201 });
    }
  );

  return push;
}

function makeBrowser(service: Service) {
  const endpoint = SERVICES[service] + randomBytes(12).toString("hex");
  const keys = createECDH("prime256v1");
  keys.generateKeys();
  const auth = randomBytes(16);

  return {
    service,
    subscription: {
      endpoint,
      p256dh: keys.getPublicKey("base64url"),
      auth: auth.toString("base64url"),
    },
    /** Cadence's cookies in this browser. */
    cookie: undefined as string | undefined,
    /** The service has forgotten it, as after clearing site data. */
    forgotten: false,
    /** The service answers 403 for this browser alone. */
    rejected: false,
    received: [] as Received[],
    decrypt(message: Buffer) {
      const salt = message.subarray(0, 16);
      const keyEnd = 21 + message[20];
      const senderKey = message.subarray(21, keyEnd);
      const derive = (key: Buffer, salt: Buffer, info: Buffer, size: number) =>
        Buffer.from(hkdfSync("sha256", key, salt, info, size));
      const shared = derive(
        keys.computeSecret(senderKey),
        auth,
        Buffer.concat([
          Buffer.from("WebPush: info\0"),
          keys.getPublicKey(),
          senderKey,
        ]),
        32
      );
      const label = (name: string) =>
        Buffer.from(`Content-Encoding: ${name}\0`);
      const decipher = createDecipheriv(
        "aes-128-gcm",
        derive(shared, salt, label("aes128gcm"), 16),
        derive(shared, salt, label("nonce"), 12)
      );
      decipher.setAuthTag(message.subarray(-16));
      const padded = Buffer.concat([
        decipher.update(message.subarray(keyEnd, -16)),
        decipher.final(),
      ]);
      return padded.subarray(0, padded.lastIndexOf(2)).toString();
    },
  };
}

const claimsSchema = z.object({
  aud: z.string(),
  exp: z.number(),
  sub: z.string(),
});

/** Null if the request isn't signed for this service with the right key. */
function readSender(request: Request, publicKey: string) {
  const [, token, key] =
    /^vapid t=(.+), ?k=(.+)$/.exec(
      request.headers.get("Authorization") ?? ""
    ) ?? [];
  if (!token || key !== publicKey) return null;

  const [header, payload, signature] = token.split(".");
  const point = Buffer.from(publicKey, "base64url");
  const signed = verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    {
      key: createPublicKey({
        format: "jwk",
        key: {
          kty: "EC",
          crv: "P-256",
          x: point.subarray(1, 33).toString("base64url"),
          y: point.subarray(33).toString("base64url"),
        },
      }),
      dsaEncoding: "ieee-p1363",
    },
    Buffer.from(signature, "base64url")
  );
  const claims = claimsSchema.parse(
    JSON.parse(Buffer.from(payload, "base64url").toString())
  );
  const secondsLeft = claims.exp - Date.now() / 1000;
  const valid =
    signed &&
    claims.aud === new URL(request.url).origin &&
    secondsLeft > 0 &&
    secondsLeft <= 24 * 60 * 60;
  return valid ? { contact: claims.sub } : null;
}
