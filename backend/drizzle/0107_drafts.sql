CREATE TABLE `drafts` (
	`key` text PRIMARY KEY NOT NULL,
	`session_id` text,
	`value` text,
	`changed_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
