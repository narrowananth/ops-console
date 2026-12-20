CREATE TABLE `session_checkpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`message_id` text,
	`status` text NOT NULL,
	`commit_sha` text,
	`files` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "session_checkpoints_status" CHECK("session_checkpoints"."status" IN ('ready', 'missing'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_checkpoints_ordinal` ON `session_checkpoints` (`session_id`,`ordinal`);