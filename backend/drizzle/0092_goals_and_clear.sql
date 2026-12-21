ALTER TABLE `sessions` ADD `goal` text;--> statement-breakpoint
CREATE TABLE `cleared_conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`messages` text NOT NULL,
	`sdk_session_id` text,
	`codex_thread_id` text,
	`cleared_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `cleared_conversations_session_idx` ON `cleared_conversations` (`session_id`,`cleared_at`);
