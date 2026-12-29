CREATE TABLE `knock_deletions` (
	`knock_id` text PRIMARY KEY NOT NULL,
	`final_from` text NOT NULL,
	`first_tried_at` text,
	`next_try_at` text NOT NULL
);
