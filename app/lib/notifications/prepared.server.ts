import { db } from "~/db";

/**
 * Keeps a query that the job makes at every run, because building one takes far
 * longer than running it. Its values must be placeholders. Each database gets
 * its own copy, because every test has its own database.
 */
export function prepareOnce<Query>(build: () => Query) {
  const built = new WeakMap<object, Query>();
  return () => {
    const known = built.get(db);
    if (known) return known;
    const query = build();
    built.set(db, query);
    return query;
  };
}
