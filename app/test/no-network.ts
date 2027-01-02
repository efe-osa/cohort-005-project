import net from "node:net";
import { afterEach } from "vitest";

// Runs before every test file. Tests use fakes, so a connection to anywhere but
// this computer is a mistake: it is refused, and the test fails even if the
// code under test swallowed the error. Every request Node makes goes through
// here, whether it comes from `fetch`, `node:https` or an SDK.

const LOCAL = new Set(["localhost", "127.0.0.1", "::1"]);
let refused: string[] = [];

/** The hosts refused so far. Reading them stops the test failing over them. */
export function takeRefusedConnections() {
  const hosts = refused;
  refused = [];
  return hosts;
}

const connect = net.Socket.prototype.connect;

function guardedConnect(this: net.Socket, ...args: unknown[]) {
  const host = hostOf(args);
  if (host !== null && !LOCAL.has(host)) {
    refused.push(host);
    const error = new Error(`Tests must not connect to ${host}. Use a fake.`);
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return Reflect.apply(connect, this, args);
}

/** Where a call to `connect` goes, or null for a local socket file. */
function hostOf(args: unknown[]): string | null {
  // Node passes itself the arguments already gathered into one list.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (typeof first === "object" && first !== null) {
    if ("path" in first && first.path) return null;
    return "host" in first && first.host ? String(first.host) : "localhost";
  }
  if (typeof first === "string" && Number.isNaN(Number(first))) return null;
  return typeof second === "string" ? second : "localhost";
}

Reflect.set(net.Socket.prototype, "connect", guardedConnect);

// A developer's own keys must not reach a test.
for (const name of Object.keys(process.env)) {
  if (/^(KNOCK_|VAPID_|RESEND_|ALERT_|REFUND_EMAIL_|APP_URL$)/.test(name)) {
    delete process.env[name];
  }
}

afterEach(() => {
  const hosts = takeRefusedConnections();
  if (hosts.length > 0) {
    throw new Error(`This test tried to connect to ${hosts.join(", ")}.`);
  }
});
