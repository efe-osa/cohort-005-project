import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { NotificationType } from "../app/db/schema";

it("has a Knock workflow for every type of Notification", () => {
  const workflows = readdirSync(
    path.resolve(import.meta.dirname, "../knock/workflows")
  );
  expect(workflows).toEqual(
    expect.arrayContaining(Object.values(NotificationType))
  );
});
