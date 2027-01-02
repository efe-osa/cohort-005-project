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

const read = (
  knockId: string,
  query: { having?: Record<string, string>; unseenOnly?: boolean } = {}
) =>
  knock.readFeed(knockId, {
    limit: 50,
    ...query,
    signal: AbortSignal.timeout(10_000),
  });

let failures = 0;
function check(what: string, passed: boolean) {
  console.log(`${passed ? "ok    " : "FAILED"} ${what}`);
  if (!passed) failures++;
}

/** Looks every 10 seconds, for up to 12 minutes. */
async function feedEmpties() {
  for (let tries = 0; tries < 72; tries++) {
    if ((await read(recipient)).entries.length === 0) return true;
    await sleep(10_000);
  }
  return false;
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

    const { entries } = await read(recipient, {
      having: { event_id: event.id },
    });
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
      (await read(stranger, { having: { event_id: event.id } })).entries
        .length === 0
    );

    const before = (await read(recipient)).meta.unseen_count;
    if (entries[0]) await knock.markSeen([entries[0].id]);
    await sleep(2_000);
    const after = (await read(recipient)).meta.unseen_count;
    check(`${workflow}: marking it as seen clears it`, before - after === 1);
  }

  // What the tabs and "Mark all as seen" ask for. Everything above is Learning.
  const learning = await read(recipient, { having: { area: "Learning" } });
  check("a tab holds its own area", learning.entries.length > 0);
  const team = await read(recipient, { having: { area: "Team" } });
  check("a tab holds no other area", team.entries.length === 0);
  const unseen = await read(recipient, { unseenOnly: true });
  check(
    "asking for unseen ones leaves out the rest",
    unseen.entries.length === 0
  );

  // What cleaning up after someone relies on. This also removes the made-up
  // person.
  await knock.deletePerson(recipient);
  console.log("       Deleting the person. Knock says it can take 10 minutes.");
  check("deleting a person empties their feed", await feedEmpties());
  await knock.deletePerson(recipient);
  check("deleting them again does no harm", true);

  // The feed looks empty before Knock has finished deleting. An event sent in
  // that gap brings the old Notifications back for a while.
  await sleep(60_000);

  const late = uniqueId();
  await knock.send({
    id: late,
    workflow: NotificationType.NewReply,
    recipients: [recipient],
    emailAddress: null,
    payload: { area: "Learning", occurred_at: new Date().toISOString() },
  });
  await sleep(5_000);
  const { entries } = await read(recipient);
  check(
    "a late event brings back only itself",
    entries.length === 1 && entries[0].data?.event_id === late
  );
  await knock.deletePerson(recipient);
  check("a second deletion empties the feed again", await feedEmpties());
} catch (error) {
  check(`Knock answered: ${describeKnockError(error)}`, false);
}

process.exitCode = failures > 0 ? 1 : 0;
