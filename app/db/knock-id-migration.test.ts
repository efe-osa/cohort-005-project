import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { users } from "./schema";

// The migration that gave everyone an id at Knock.
const MIGRATION = 13;
const migrationsFolder = path.resolve(import.meta.dirname, "../../drizzle");

let earlier: string;

/** A copy of the migrations that stops before the one under test. */
beforeEach(() => {
  earlier = mkdtempSync(path.join(tmpdir(), "cadence-migrations-"));
  cpSync(migrationsFolder, earlier, { recursive: true });
  const file = path.join(earlier, "meta/_journal.json");
  const journal = z
    .object({ entries: z.array(z.object({ idx: z.number() }).passthrough()) })
    .passthrough()
    .parse(JSON.parse(readFileSync(file, "utf8")));
  journal.entries = journal.entries.filter(({ idx }) => idx < MIGRATION);
  writeFileSync(file, JSON.stringify(journal));
});

afterEach(() => rmSync(earlier, { recursive: true }));

it("gives each existing account its own random id", () => {
  const sqlite = new Database(":memory:");
  const db = drizzle(sqlite);
  migrate(db, { migrationsFolder: earlier });
  const add = sqlite.prepare(
    "insert into users (name, email, role, created_at) values (?, ?, 'student', '')"
  );
  for (const name of ["Ada", "Ben", "Mia"]) add.run(name, `${name}@x.com`);

  migrate(db, { migrationsFolder });

  const ids = db.select({ knockId: users.knockId }).from(users).all();
  for (const { knockId } of ids)
    expect(knockId).toMatch(/^cadence_[0-9a-f]{32}$/);
  expect(new Set(ids.map(({ knockId }) => knockId)).size).toBe(3);
});
