ALTER TABLE `sessions` ADD `spawn_role` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `spawn_result` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `spawn_result_at` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `spawn_delivered_at` text;--> statement-breakpoint
CREATE TABLE `opened_repo_checkpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`repo_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`status` text NOT NULL,
	`commit_sha` text,
	`files` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "opened_repo_checkpoints_status" CHECK("opened_repo_checkpoints"."status" IN ('ready', 'missing'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `opened_repo_checkpoints_ordinal` ON `opened_repo_checkpoints` (`session_id`,`repo_id`,`ordinal`);--> statement-breakpoint
CREATE TABLE `imported_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`agent` text NOT NULL,
	`native_id` text NOT NULL,
	`session_id` text NOT NULL,
	`imported_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "imported_sessions_agent" CHECK("imported_sessions"."agent" IN ('claude', 'codex'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `imported_sessions_native` ON `imported_sessions` (`agent`,`native_id`);
