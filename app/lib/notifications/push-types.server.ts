import { and, eq, inArray } from "drizzle-orm";
import { db } from "~/db";
import { purchases, PushType, pushTypesOff, UserRole } from "~/db/schema";
import type { Transaction } from "./outbox.server";
import type { PushChoice } from "./push";

// Which types of push each person wants, in every browser.

type Person = { id: number; role: UserRole };

const types: (Omit<PushChoice, "on"> & {
  /**
   * Whether they see its switch, and so may be pushed it. Their choice is kept
   * either way.
   */
  isFor(person: Person): boolean;
})[] = [
  { type: PushType.Replies, area: "Learning", isFor: () => true },
  {
    type: PushType.RefundDecisions,
    area: "Purchases",
    isFor: ({ id }) => hasBoughtSomething(id),
  },
  {
    type: PushType.NewDiscussions,
    area: "Teaching",
    isFor: ({ role }) => role === UserRole.Instructor,
  },
  {
    type: PushType.CourseStatusChanges,
    area: "Teaching",
    isFor: ({ role }) => role === UserRole.Instructor,
  },
  {
    type: PushType.NewRefundRequests,
    area: "Platform",
    isFor: ({ role }) => role === UserRole.Admin,
  },
];

/** The types this person could receive, in the order their switches are shown. */
export function readPushChoices(person: Person): PushChoice[] {
  const off = db
    .select({ type: pushTypesOff.type })
    .from(pushTypesOff)
    .where(eq(pushTypesOff.userId, person.id))
    .all()
    .map(({ type }) => type);
  return types
    .filter(({ isFor }) => isFor(person))
    .map(({ type, area }) => ({ type, area, on: !off.includes(type) }));
}

/** The user id must come from the session, never from the request. */
export function choosePushType(userId: number, type: PushType, on: boolean) {
  if (on) {
    db.delete(pushTypesOff)
      .where(and(eq(pushTypesOff.userId, userId), eq(pushTypesOff.type, type)))
      .run();
  } else {
    db.insert(pushTypesOff)
      .values({ userId, type })
      .onConflictDoNothing()
      .run();
  }
}

/**
 * Those of these people who have the type on. Someone who doesn't see its switch
 * counts as off, because they couldn't turn it off. A course's instructor can
 * have lost that role.
 */
export function whoHasTypeOn<P extends Person>(
  tx: Transaction,
  people: P[],
  type: PushType
) {
  const off = tx
    .select({ userId: pushTypesOff.userId })
    .from(pushTypesOff)
    .where(
      and(
        eq(pushTypesOff.type, type),
        inArray(
          pushTypesOff.userId,
          people.map(({ id }) => id)
        )
      )
    )
    .all()
    .map(({ userId }) => userId);
  const isFor = types.find((shown) => shown.type === type)?.isFor;
  return people.filter((person) => isFor?.(person) && !off.includes(person.id));
}

function hasBoughtSomething(userId: number) {
  const purchase = db
    .select({ id: purchases.id })
    .from(purchases)
    .where(eq(purchases.userId, userId))
    .limit(1)
    .get();
  return purchase !== undefined;
}
