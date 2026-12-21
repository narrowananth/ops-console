CREATE TABLE `command_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`command` text NOT NULL,
	`response` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "command_receipts_response_json" CHECK(json_valid("command_receipts"."response"))
);
--> statement-breakpoint
CREATE INDEX `command_receipts_created_idx` ON `command_receipts` (`created_at`);--> statement-breakpoint
ALTER TABLE `approvals` ADD `remember` text;--> statement-breakpoint
CREATE TABLE `approval_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text,
	`kind` text NOT NULL,
	`match` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `approval_grants_match_idx` ON `approval_grants` (`kind`,`match`);
--> statement-breakpoint
ALTER TABLE `sessions` ADD `model_options` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `prepared_from` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `prepared_copy` text;--> statement-breakpoint
CREATE TABLE `repo_session_defaults` (
	`repo_id` text PRIMARY KEY NOT NULL,
	`model` text,
	`effort` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
