CREATE TABLE `push_services` (
	`service` text PRIMARY KEY NOT NULL,
	`last_accepted_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `push_sends` ADD `first_tried_at` text;--> statement-breakpoint
ALTER TABLE `push_sends` ADD `next_try_at` text;--> statement-breakpoint
ALTER TABLE `push_sends` ADD `last_error` text;