import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { NotificationType } from "../app/db/schema";

const folder = path.resolve(import.meta.dirname, "../knock/workflows");

it("has a Knock workflow for every type of Notification", () => {
  expect(readdirSync(folder)).toEqual(
    expect.arrayContaining(Object.values(NotificationType))
  );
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
