CREATE TABLE `session_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`icon` text,
	`position` real NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `sessions` ADD `group_id` text REFERENCES session_groups(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `sessions` ADD `group_order` real;--> statement-breakpoint
CREATE INDEX `sessions_group_idx` ON `sessions` (`group_id`);
