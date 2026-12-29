import https from "node:https";
import { expect, it } from "vitest";
import { takeRefusedConnections } from "./no-network";

it("refuses a real service, however it is reached", async () => {
  await expect(fetch("https://api.eu.knock.app/v1")).rejects.toThrow();
  await expect(
    new Promise((resolve, reject) => {
      https.get("https://fcm.googleapis.com/", resolve).on("error", reject);
    })
  ).rejects.toThrow("Tests must not connect to fcm.googleapis.com");

  expect(takeRefusedConnections()).toEqual([
    "api.eu.knock.app",
    "fcm.googleapis.com",
  ]);
});
