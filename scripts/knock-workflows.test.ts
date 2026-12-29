import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { NotificationType } from "../app/db/schema";
import { EMAIL_WORKFLOW } from "../app/lib/notifications/email.server";

it("has a Knock workflow for every type of Notification", () => {
  const workflows = readdirSync(
    path.resolve(import.meta.dirname, "../knock/workflows")
  );
  expect(workflows).toEqual(
    expect.arrayContaining(Object.values(NotificationType))
  );
});

// Knock doesn't escape values itself, and an email holds what people wrote.
it("escapes every value in the refund email's HTML", () => {
  const html = readFileSync(
    path.resolve(
      import.meta.dirname,
      `../knock/workflows/${EMAIL_WORKFLOW}/email/html_body.html`
    ),
    "utf8"
  );
  const values = html.match(/{{.*?}}/g) ?? [];
  expect(values).toHaveLength(2);
  for (const value of values) expect(value).toMatch(/^{{ [\w.]+ \| escape\b/);
});
