CREATE TABLE `push_browsers` (
	`browser_id` text NOT NULL,
	`user_id` integer NOT NULL,
	`answer` text NOT NULL,
	`last_visit_at` text NOT NULL,
	PRIMARY KEY(`browser_id`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `push_browsers_user_idx` ON `push_browsers` (`user_id`);