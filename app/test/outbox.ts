import { sql } from "drizzle-orm";
import { db } from "~/db";

/** Runs something while no event can be saved. */
export async function withoutOutbox(run: () => Promise<unknown>) {
  db.run(
    sql`create trigger fail_event after insert on outbox_events
        begin select raise(abort, 'no'); end`
  );
  try {
    await run();
  } finally {
    db.run(sql`drop trigger fail_event`);
  }
}
