import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  primaryKey,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

export enum UserRole {
  Student = "student",
  Instructor = "instructor",
  Admin = "admin",
}

export enum CourseStatus {
  Draft = "draft",
  Published = "published",
  Archived = "archived",
}

export enum LessonProgressStatus {
  NotStarted = "not_started",
  InProgress = "in_progress",
  Completed = "completed",
}

export enum QuestionType {
  MultipleChoice = "multiple_choice",
  TrueFalse = "true_false",
}

export enum RefundRequestStatus {
  Open = "open",
  Approved = "approved",
  Declined = "declined",
}

export enum RefundStatus {
  Processing = "processing",
  Failed = "failed",
  Issued = "issued",
}

export enum TeamMemberRole {
  Admin = "admin",
  Member = "member",
}

/** One per Notification. Also the key of its workflow at Knock. */
export enum NotificationType {
  NewReply = "new-reply",
  NewDiscussion = "new-discussion",
  CourseStatusChanged = "course-status-changed",
  SeatClaimed = "seat-claimed",
  RoleChanged = "role-changed",
  NewRefundRequest = "new-refund-request",
  RefundRequestApproved = "refund-request-approved",
  RefundRequestDeclined = "refund-request-declined",
}

/** One per switch in Settings. A switch can cover several Notifications. */
export enum PushType {
  Replies = "replies",
  RefundDecisions = "refund-decisions",
  NewDiscussions = "new-discussions",
  CourseStatusChanges = "course-status-changes",
  NewRefundRequests = "new-refund-requests",
}

/** One per refund email. They all use the same workflow at Knock. */
export enum EmailType {
  RefundRequestMade = "refund-request-made-email",
  RefundRequestApproved = "refund-request-approved-email",
  RefundRequestDeclined = "refund-request-declined-email",
}

export enum OutboxStatus {
  /** Not accepted by Knock yet, whether or not it has been tried. */
  Pending = "pending",
  Accepted = "accepted",
  /** Given up on. The job never sends it again, but the repair command can. */
  Failed = "failed",
  /** Knock isn't set up here, so it will never be sent. Development only. */
  Skipped = "skipped",
}

// ─── Tables ───

// How Knock knows someone. Random, so it gives nothing away and can't be
// guessed, and so a reset database never hands someone a stranger's feed.
function newKnockId() {
  return `cadence_${crypto.randomUUID().replaceAll("-", "")}`;
}

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  role: text("role").notNull().$type<UserRole>(),
  avatarUrl: text("avatar_url"),
  bio: text("bio"),
  knockId: text("knock_id").notNull().unique().$defaultFn(newKnockId),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
});

export const courses = sqliteTable("courses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description").notNull(),
  notes: text("notes"),
  // Markdown, non-empty. Enforced on write.
  salesCopy: text("sales_copy").notNull(),
  instructorId: integer("instructor_id")
    .notNull()
    .references(() => users.id),
  categoryId: integer("category_id")
    .notNull()
    .references(() => categories.id),
  status: text("status").notNull().$type<CourseStatus>(),
  coverImageUrl: text("cover_image_url"),
  price: integer("price").notNull().default(0),
  pppEnabled: integer("ppp_enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const modules = sqliteTable("modules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  courseId: integer("course_id")
    .notNull()
    .references(() => courses.id),
  title: text("title").notNull(),
  position: integer("position").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const lessons = sqliteTable("lessons", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  moduleId: integer("module_id")
    .notNull()
    .references(() => modules.id),
  title: text("title").notNull(),
  content: text("content"),
  videoUrl: text("video_url"),
  githubRepoUrl: text("github_repo_url"),
  position: integer("position").notNull(),
  durationMinutes: integer("duration_minutes"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const enrollments = sqliteTable(
  "enrollments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id),
    enrolledAt: text("enrolled_at")
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    completedAt: text("completed_at"),
  },
  (table) => [index("enrollments_course_idx").on(table.courseId)]
);

export const lessonProgress = sqliteTable(
  "lesson_progress",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    lessonId: integer("lesson_id")
      .notNull()
      .references(() => lessons.id),
    status: text("status").notNull().$type<LessonProgressStatus>(),
    completedAt: text("completed_at"),
  },
  (table) => [
    index("lesson_progress_user_lesson_idx").on(table.userId, table.lessonId),
  ]
);

export const quizzes = sqliteTable("quizzes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  lessonId: integer("lesson_id")
    .notNull()
    .references(() => lessons.id),
  title: text("title").notNull(),
  passingScore: real("passing_score").notNull(),
});

export const quizQuestions = sqliteTable("quiz_questions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  quizId: integer("quiz_id")
    .notNull()
    .references(() => quizzes.id),
  questionText: text("question_text").notNull(),
  questionType: text("question_type").notNull().$type<QuestionType>(),
  position: integer("position").notNull(),
});

export const quizOptions = sqliteTable("quiz_options", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  questionId: integer("question_id")
    .notNull()
    .references(() => quizQuestions.id),
  optionText: text("option_text").notNull(),
  isCorrect: integer("is_correct", { mode: "boolean" }).notNull(),
});

export const quizAttempts = sqliteTable("quiz_attempts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  quizId: integer("quiz_id")
    .notNull()
    .references(() => quizzes.id),
  score: real("score").notNull(),
  passed: integer("passed", { mode: "boolean" }).notNull(),
  attemptedAt: text("attempted_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const quizAnswers = sqliteTable("quiz_answers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  attemptId: integer("attempt_id")
    .notNull()
    .references(() => quizAttempts.id),
  questionId: integer("question_id")
    .notNull()
    .references(() => quizQuestions.id),
  selectedOptionId: integer("selected_option_id")
    .notNull()
    .references(() => quizOptions.id),
});

export const purchases = sqliteTable(
  "purchases",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id),
    amountPaid: integer("amount_paid").notNull(),
    country: text("country"),
    createdAt: text("created_at")
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (table) => [index("purchases_course_idx").on(table.courseId)]
);

// The ask. A Platform Admin's decision on it is final.
export const refundRequests = sqliteTable(
  "refund_requests",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    purchaseId: integer("purchase_id")
      .notNull()
      .references(() => purchases.id),
    status: text("status")
      .notNull()
      .$type<RefundRequestStatus>()
      .default(RefundRequestStatus.Open),
    // The Buyer's own words, in the box on the course page.
    reason: text("reason").notNull(),
    requestedAt: text("requested_at")
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    // Both null while the request is Open.
    decidedAt: text("decided_at"),
    decidedByUserId: integer("decided_by_user_id").references(() => users.id),
    // Set only when Declined. Goes into the Buyer's email.
    declineReason: text("decline_reason"),
    // The emails about it that never arrived. Held-back ones aren't listed.
    undeliveredEmails: text("undelivered_emails", { mode: "json" })
      .notNull()
      .$type<EmailType[]>()
      .default([]),
  },
  (table) => [index("refund_requests_purchase_idx").on(table.purchaseId)]
);

// The money going back. Created when a Refund Request is Approved.
export const refunds = sqliteTable(
  "refunds",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    refundRequestId: integer("refund_request_id")
      .notNull()
      .references(() => refundRequests.id),
    status: text("status")
      .notNull()
      .$type<RefundStatus>()
      .default(RefundStatus.Processing),
    amount: integer("amount").notNull(),
    createdAt: text("created_at")
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (table) => [uniqueIndex("refunds_request_unique").on(table.refundRequestId)]
);

export const teams = sqliteTable("teams", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const teamMembers = sqliteTable("team_members", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  teamId: integer("team_id")
    .notNull()
    .references(() => teams.id),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  role: text("role").notNull().$type<TeamMemberRole>(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const coupons = sqliteTable("coupons", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  teamId: integer("team_id")
    .notNull()
    .references(() => teams.id),
  courseId: integer("course_id")
    .notNull()
    .references(() => courses.id),
  code: text("code").notNull().unique(),
  purchaseId: integer("purchase_id")
    .notNull()
    .references(() => purchases.id),
  redeemedByUserId: integer("redeemed_by_user_id").references(() => users.id),
  redeemedAt: text("redeemed_at"),
  // Set when a refund takes an Unclaimed Seat away. The row stays so that the
  // purchase is still recognisable as a Team Licence.
  removedAt: text("removed_at"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const courseRatings = sqliteTable(
  "course_ratings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    courseId: integer("course_id")
      .notNull()
      .references(() => courses.id),
    // Whole stars, 1–5. Enforced on write.
    rating: integer("rating").notNull(),
    createdAt: text("created_at")
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    updatedAt: text("updated_at")
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (table) => [
    uniqueIndex("course_ratings_user_course_unique").on(
      table.userId,
      table.courseId
    ),
  ]
);

export const comments = sqliteTable(
  "comments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    lessonId: integer("lesson_id")
      .notNull()
      .references(() => lessons.id),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    // Null for a top-level comment. Replies are one level deep only — a parent
    // must itself be top-level. Enforced on write.
    parentId: integer("parent_id").references(
      (): AnySQLiteColumn => comments.id
    ),
    // Markdown, 1–5000 chars. Enforced on write, rendered by
    // renderComment (untrusted input — never renderMarkdown).
    body: text("body").notNull(),
    createdAt: text("created_at")
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    // Null until the author edits. An explicit column rather than comparing
    // updatedAt to createdAt, which collide when both writes land in the same
    // millisecond.
    editedAt: text("edited_at"),
    // Soft delete. Deleted top-level comments keep their replies readable.
    deletedAt: text("deleted_at"),
  },
  (table) => [
    index("comments_lesson_idx").on(table.lessonId),
    index("comments_parent_idx").on(table.parentId),
  ]
);

export const videoWatchEvents = sqliteTable("video_watch_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  lessonId: integer("lesson_id")
    .notNull()
    .references(() => lessons.id),
  eventType: text("event_type").notNull(),
  positionSeconds: real("position_seconds").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// Events for Knock. Each is saved in the same transaction as the change that
// caused it, and sent by the background job. What is sent never changes after the
// first try, because Knock rejects a repeated key with different content.
export const outboxEvents = sqliteTable(
  "outbox_events",
  {
    // Random. Also the idempotency key at Knock, and `event_id` in the feed.
    // 32 letters and digits, the most a push service allows for a Topic.
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID().replaceAll("-", "")),
    type: text("type").notNull().$type<NotificationType | EmailType>(),
    // What Knock is given about the event. For a Notification: references, never
    // details. For an email: its whole content.
    payload: text("payload", { mode: "json" })
      .notNull()
      .$type<Record<string, string | number>>(),
    // The recipients' Knock ids.
    recipients: text("recipients", { mode: "json" })
      .notNull()
      .$type<string[]>(),
    // The Knock ids of the recipients who had this type of push on when it
    // happened, whether or not they have a browser to push to. Null if it's
    // never pushed.
    pushRecipients: text("push_recipients", { mode: "json" }).$type<string[]>(),
    // Where an email goes. Null for a Notification.
    emailAddress: text("email_address"),
    status: text("status")
      .notNull()
      .$type<OutboxStatus>()
      .default(OutboxStatus.Pending),
    occurredAt: text("occurred_at").notNull(),
    // Null until the job first tries to send it.
    firstTriedAt: text("first_tried_at"),
    nextTryAt: text("next_try_at").notNull(),
    acceptedAt: text("accepted_at"),
    // Why the last try failed: a status and a code, never Knock's own message.
    lastError: text("last_error"),
    // Set once Knock has refused the event outright, and kept until it's sent.
    // Events refused for the same reason share it. See `problems.server.ts`.
    rejection: text("rejection"),
    gaveUpAt: text("gave_up_at"),
    // For an email Knock accepted: when to ask next whether it was delivered.
    checkDeliveryAt: text("check_delivery_at"),
    // When Knock said that the email wasn't delivered.
    undeliveredAt: text("undelivered_at"),
    // When the developer was told that it gave up or wasn't delivered.
    reportedAt: text("reported_at"),
  },
  (table) => [index("outbox_events_due_idx").on(table.status, table.nextTryAt)]
);

// People whose data Knock must still delete. Not linked to `users`, because the
// account can be gone by then. See `clean-up.server.ts`.
export const knockDeletions = sqliteTable("knock_deletions", {
  knockId: text("knock_id").primaryKey(),
  // A deletion from this time on is the last one. An event sent before then can
  // bring the person back at Knock.
  finalFrom: text("final_from").notNull(),
  // Null until the job first tries this deletion. There are usually two.
  firstTriedAt: text("first_tried_at"),
  nextTryAt: text("next_try_at").notNull(),
});

// What the developer has already been told is broken, so that they're told once.
// See `outages.server.ts`.
export const outages = sqliteTable(
  "outages",
  {
    // What stops working together, such as "knock".
    area: text("area").notNull(),
    key: text("key").notNull(),
    lastFailedAt: text("last_failed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.area, table.key] })]
);

// Emails to the developer that Resend hasn't accepted yet. They hold nothing
// personal. Deleted once sent or given up on.
export const developerAlerts = sqliteTable("developer_alerts", {
  // Random. Also the idempotency key at Resend.
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  subject: text("subject").notNull(),
  text: text("text").notNull(),
  firstTriedAt: text("first_tried_at"),
  nextTryAt: text("next_try_at").notNull(),
});

// ─── Push ───

export enum PushAnswer {
  On = "on",
  /** Turned off in Settings. */
  Off = "off",
  /** Said "Not now" to an offer, or closed or ignored the browser's prompt. */
  NotNow = "not-now",
  /** Chose "Block" in the browser's prompt. */
  Blocked = "blocked",
  /** The browser uses a push service we don't know. */
  Unsupported = "unsupported",
}

// What someone last chose about push in one browser. Kept when they sign out,
// so that push comes back when they do, and deleted 12 months after their last
// visit there. The browser's id is a random one from a cookie.
export const pushBrowsers = sqliteTable(
  "push_browsers",
  {
    browserId: text("browser_id").notNull(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    // `NotNow` only if they never gave another: it doesn't replace one.
    answer: text("answer").notNull().$type<PushAnswer>(),
    notNowCount: integer("not_now_count").notNull().default(0),
    lastNotNowAt: text("last_not_now_at"),
    lastVisitAt: text("last_visit_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.browserId, table.userId] }),
    index("push_browsers_user_idx").on(table.userId),
  ]
);

// Where to send push for someone in one browser. A row exists only while they
// have push on there and are signed in, as far as we know. It always has a row
// in `push_browsers` too, and goes 30 days after the last visit.
export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // Unique, so a browser never gets the pushes of two people.
    browserId: text("browser_id").notNull().unique(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    // The browser's address at its push service. Whoever has it can reach the
    // browser, so it's a secret: never log it.
    endpoint: text("endpoint").notNull().unique(),
    // The browser's keys, which each push is encrypted with.
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    // The key of ours it was made with. The service refuses any other.
    vapidPublicKey: text("vapid_public_key").notNull(),
    createdAt: text("created_at")
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (table) => [index("push_subscriptions_user_idx").on(table.userId)]
);

// The types of push someone has turned off, in every browser. All start on, so
// only these are kept. They stay if the person loses the role or the course
// that shows them the switch, in case they get it back.
export const pushTypesOff = sqliteTable(
  "push_types_off",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    type: text("type").notNull().$type<PushType>(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.type] })]
);

// A push still to be sent to one browser. Saved in the same transaction that
// marks the event as accepted, and deleted once it's dealt with. It goes with
// its subscription, so a browser someone has left gets nothing more.
export const pushSends = sqliteTable(
  "push_sends",
  {
    eventId: text("event_id")
      .notNull()
      .references(() => outboxEvents.id, { onDelete: "cascade" }),
    subscriptionId: integer("subscription_id")
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: "cascade" }),
    // Both null until the job first tries to send it.
    firstTriedAt: text("first_tried_at"),
    nextTryAt: text("next_try_at"),
    // Why the last try failed: a status, or the name of an error.
    lastError: text("last_error"),
  },
  (table) => [primaryKey({ columns: [table.eventId, table.subscriptionId] })]
);

// When each push service last took a push, so that the developer hears once
// about one that stops. See `push-problems.server.ts`.
export const pushServices = sqliteTable("push_services", {
  service: text("service").primaryKey(),
  lastAcceptedAt: text("last_accepted_at").notNull(),
});
