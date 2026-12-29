import { and, eq, inArray } from "drizzle-orm";
import { db } from "~/db";
import {
  courses,
  purchases,
  PushType,
  pushTypesOff,
  UserRole,
} from "~/db/schema";
import type { Transaction } from "./outbox.server";
import type { PushChoice } from "./push";

// Which types of push each person wants, in every browser.

type Person = { id: number; role: UserRole };

/** The database, inside a transaction or not. */
type Reader = Pick<Transaction, "selectDistinct">;

/**
 * Those of these people who see a type's switch, and so may be pushed it. Takes
 * them all at once, so that it needs at most one query.
 */
type Rule = <P extends Person>(reader: Reader, people: P[]) => P[];

const types: (Omit<PushChoice, "on"> & {
  /** Someone's choice is kept even while they don't see its switch. */
  whoSees: Rule;
})[] = [
  { type: PushType.Replies, area: "Learning", whoSees: (_, people) => people },
  { type: PushType.RefundDecisions, area: "Purchases", whoSees: buyers },
  { type: PushType.NewDiscussions, area: "Teaching", whoSees: teachers },
  { type: PushType.CourseStatusChanges, area: "Teaching", whoSees: teachers },
  { type: PushType.NewRefundRequests, area: "Platform", whoSees: admins },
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
    .filter(({ whoSees }) => whoSees(db, [person]).length > 0)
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
 * counts as off, because they couldn't turn it off.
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
        inArray(pushTypesOff.userId, idsOf(people))
      )
    )
    .all()
    .map(({ userId }) => userId);
  const seeing =
    types.find((shown) => shown.type === type)?.whoSees(tx, people) ?? [];
  return seeing.filter(({ id }) => !off.includes(id));
}

/** Anyone who has bought something. */
function buyers<P extends Person>(reader: Reader, people: P[]) {
  const found = reader
    .selectDistinct({ id: purchases.userId })
    .from(purchases)
    .where(inArray(purchases.userId, idsOf(people)))
    .all();
  return people.filter(({ id }) => found.some((buyer) => buyer.id === id));
}

/** Instructors, and anyone else who owns a course, whatever their role. */
function teachers<P extends Person>(reader: Reader, people: P[]) {
  const owners = reader
    .selectDistinct({ id: courses.instructorId })
    .from(courses)
    .where(inArray(courses.instructorId, idsOf(people)))
    .all();
  return people.filter(
    ({ id, role }) =>
      role === UserRole.Instructor || owners.some((owner) => owner.id === id)
  );
}

function admins<P extends Person>(_: Reader, people: P[]) {
  return people.filter(({ role }) => role === UserRole.Admin);
}

function idsOf(people: Person[]) {
  return people.map(({ id }) => id);
}
