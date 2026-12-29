import { missingEmailSettings } from "./email.server";
import { startJob } from "./job.server";
import { missingKnockSettings } from "./knock.server";
import { missingPushSettings } from "./push-services.server";

/**
 * Called once, as the server starts. Production refuses to start without its
 * keys, because Notifications would otherwise go missing unnoticed.
 */
export function startNotifications() {
  const missing = [...missingKnockSettings(), ...missingPushSettings()];
  // Development sends email through Knock alone, and links to itself.
  if (!import.meta.env.DEV) missing.push(...missingEmailSettings());
  if (missing.length > 0) {
    const message = `Notifications aren't set up. Missing: ${missing.join(", ")}`;
    if (!import.meta.env.DEV) throw new Error(message);
    console.warn(
      `[notifications] ${message}. See "Notifications" in README.md`
    );
  }
  return startJob();
}
