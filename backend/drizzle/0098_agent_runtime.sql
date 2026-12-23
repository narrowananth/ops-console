CREATE TABLE `command_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`command` text NOT NULL,
	`response` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "command_receipts_response_json" CHECK(json_valid("command_receipts"."response"))
);
--> statement-breakpoint
CREATE INDEX `command_receipts_created_idx` ON `command_receipts` (`created_at`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `model_options` text;--> statement-breakpoint
CREATE TABLE `repo_session_defaults` (
	`repo_id` text PRIMARY KEY NOT NULL,
	`model` text,
	`effort` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
