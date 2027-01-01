import { repairCommand } from "../app/lib/notifications/repair.server";

// Lists, resends or dismisses the events Cadence gave up on. Run it on the
// server, from the folder that holds data.db. See "Failed events" in README.md.

const { ok, output } = await repairCommand(process.argv.slice(2));
if (ok) console.log(output);
else console.error(output);
process.exitCode = ok ? 0 : 1;
