import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { NotificationType } from "../app/db/schema";
import { EMAIL_WORKFLOW } from "../app/lib/notifications/email.server";

const folder = path.resolve(import.meta.dirname, "../knock/workflows");

it("has a Knock workflow for every type of Notification", () => {
  expect(readdirSync(folder)).toEqual(
    expect.arrayContaining(Object.values(NotificationType))
  );
});

// Knock doesn't escape values itself, and an email holds what people wrote.
it("escapes every value in the refund email's HTML", () => {
  const html = readFileSync(
    path.join(folder, EMAIL_WORKFLOW, "email/html_body.html"),
    "utf8"
  );
  const values = html.match(/{{.*?}}/g) ?? [];
  expect(values).toHaveLength(2);
  for (const value of values) expect(value).toMatch(/^{{ [\w.]+ \| escape\b/);
});

it("has no empty template in any workflow", () => {
  const templates = readdirSync(folder, {
    recursive: true,
    encoding: "utf8",
  }).filter((file) => /\.(md|html|txt)$/.test(file));
  const empty = templates.filter(
    (file) => readFileSync(path.join(folder, file), "utf8").trim() === ""
  );

  expect(templates).not.toEqual([]);
  expect(empty).toEqual([]);
});
