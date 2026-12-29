import { missingAlertSettings } from "./alerts.server";
import { invalidEmailSettings, missingEmailSettings } from "./email.server";
import { startJob } from "./job.server";
import { missingKnockSettings } from "./knock.server";
import {
  invalidPushSettings,
  missingPushSettings,
} from "./push-services.server";

/**
 * Called once, as the server starts. Production refuses to start without its
 * keys, or with ones that can't work, because Notifications would otherwise go
 * missing unnoticed.
 */
export function startNotifications() {
  const missing = [...missingKnockSettings(), ...missingPushSettings()];
  const invalid = invalidPushSettings();
  // Development only logs its alerts, and its emails link to itself.
  if (!import.meta.env.DEV) {
    missing.push(...missingEmailSettings(), ...missingAlertSettings());
    invalid.push(...invalidEmailSettings());
  }
  if (missing.length > 0 || invalid.length > 0) {
    const problems = [
      ...(missing.length > 0 ? [`Missing: ${missing.join(", ")}`] : []),
      ...(invalid.length > 0 ? [`Wrong: ${invalid.join("; ")}`] : []),
    ];
    const message = `Notifications aren't set up. ${problems.join(". ")}`;
    if (!import.meta.env.DEV) throw new Error(message);
    console.warn(
      `[notifications] ${message}. See "Notifications" in README.md`
    );
  }
  return startJob();
}
