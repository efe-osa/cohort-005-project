CREATE TABLE `developer_alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`subject` text NOT NULL,
	`text` text NOT NULL,
	`first_tried_at` text,
	`next_try_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `outages` (
	`area` text NOT NULL,
	`key` text NOT NULL,
	`last_failed_at` text NOT NULL,
	PRIMARY KEY(`area`, `key`)
);
--> statement-breakpoint
ALTER TABLE `outbox_events` ADD `last_error` text;--> statement-breakpoint
ALTER TABLE `outbox_events` ADD `rejection` text;--> statement-breakpoint
ALTER TABLE `outbox_events` ADD `gave_up_at` text;--> statement-breakpoint
ALTER TABLE `outbox_events` ADD `check_delivery_at` text;--> statement-breakpoint
ALTER TABLE `outbox_events` ADD `undelivered_at` text;--> statement-breakpoint
ALTER TABLE `outbox_events` ADD `reported_at` text;--> statement-breakpoint
ALTER TABLE `refund_requests` ADD `undelivered_emails` text DEFAULT '[]' NOT NULL;