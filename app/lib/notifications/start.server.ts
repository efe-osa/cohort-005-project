import { missingAlertSettings } from "./alerts.server";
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
  // Development only logs its alerts, and its emails link to itself.
  if (!import.meta.env.DEV) {
    missing.push(...missingEmailSettings(), ...missingAlertSettings());
  }
  if (missing.length > 0) {
    const message = `Notifications aren't set up. Missing: ${missing.join(", ")}`;
    if (!import.meta.env.DEV) throw new Error(message);
    console.warn(
      `[notifications] ${message}. See "Notifications" in README.md`
    );
  }
  return startJob();
}
