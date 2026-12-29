import { cleanUpCommand } from "../app/lib/notifications/clean-up.server";

// Deletes someone's Notification data before their account goes. Run it on the
// server, from the folder that holds data.db. See "When an account goes" in
// README.md.

const { ok, output } = cleanUpCommand(process.argv.slice(2));
if (ok) console.log(output);
else console.error(output);
process.exitCode = ok ? 0 : 1;
