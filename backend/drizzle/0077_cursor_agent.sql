CREATE TABLE `cursor_turns` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`role` text NOT NULL,
	`parts` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "cursor_turns_role" CHECK("cursor_turns"."role" IN ('user', 'agent'))
);
--> statement-breakpoint
CREATE INDEX `cursor_turns_session_idx` ON `cursor_turns` (`session_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `cursor_session_id` text;