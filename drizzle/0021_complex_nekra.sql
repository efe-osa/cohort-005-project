ALTER TABLE `push_browsers` ADD `not_now_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `push_browsers` ADD `last_not_now_at` text;