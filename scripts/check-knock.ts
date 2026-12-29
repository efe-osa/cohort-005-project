import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  connectToKnock,
  describeKnockError,
  missingKnockSettings,
} from "../app/lib/notifications/knock.server";
import { NotificationType } from "../app/db/schema";

// Checks the real Knock, which the tests never touch. Run it by hand with the
// Development key, before a release that changes the workflows or Knock's SDK.
// The people are made up, and the feeds it writes to belong to nobody.

const knock = connectToKnock();
if (!knock) {
  throw new Error(`Missing from .env: ${missingKnockSettings().join(", ")}`);
}

const uniqueId = () => randomUUID().replaceAll("-", "");
const recipient = `cadence_check${uniqueId()}`;
const stranger = `cadence_check${uniqueId()}`;

const read = (knockId: string, eventId?: string) =>
  knock.readFeed(knockId, { limit: 50, eventId, timeoutMs: 10_000 });

let failures = 0;
function check(what: string, passed: boolean) {
  console.log(`${passed ? "ok    " : "FAILED"} ${what}`);
  if (!passed) failures++;
}

try {
  for (const workflow of Object.values(NotificationType)) {
    const event = {
      id: uniqueId(),
      workflow,
      recipients: [recipient],
      emailAddress: null,
      payload: { area: "Learning", occurred_at: new Date().toISOString() },
    };
    await knock.send(event);
    await knock.send(event);
    // Knock accepts an event before it reaches the feed.
    await sleep(5_000);

    const { entries } = await read(recipient, event.id);
    check(
      `${workflow}: a repeat creates one Notification`,
      entries.length === 1
    );
    check(
      `${workflow}: comes back as it was sent`,
      entries[0]?.source.key === workflow &&
        entries[0].data?.occurred_at === event.payload.occurred_at
    );
    check(
      `${workflow}: isn't in anyone else's feed`,
      (await read(stranger, event.id)).entries.length === 0
    );

    const before = (await read(recipient)).meta.unseen_count;
    if (entries[0]) await knock.markSeen([entries[0].id]);
    await sleep(2_000);
    const after = (await read(recipient)).meta.unseen_count;
    check(`${workflow}: marking it as seen clears it`, before - after === 1);
  }
} catch (error) {
  check(`Knock answered: ${describeKnockError(error)}`, false);
}

process.exitCode = failures > 0 ? 1 : 0;
