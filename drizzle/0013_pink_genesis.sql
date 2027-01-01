CREATE TABLE `outbox_events` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`payload` text NOT NULL,
	`recipients` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`occurred_at` text NOT NULL,
	`first_tried_at` text,
	`next_try_at` text NOT NULL,
	`accepted_at` text
);
--> statement-breakpoint
CREATE INDEX `outbox_events_due_idx` ON `outbox_events` (`status`,`next_try_at`);--> statement-breakpoint
-- Written by hand from here: SQLite needs a default to add a NOT NULL column to
-- a table with rows. No account keeps it, and the unique index refuses it.
ALTER TABLE `users` ADD `knock_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `users` SET `knock_id` = 'cadence_' || lower(hex(randomblob(16)));--> statement-breakpoint
CREATE UNIQUE INDEX `users_knock_id_unique` ON `users` (`knock_id`);