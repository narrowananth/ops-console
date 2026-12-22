CREATE TABLE `feedback_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`source` text NOT NULL,
	`session_id` text,
	`kind` text NOT NULL,
	`subject` text NOT NULL,
	`expected` text NOT NULL,
	`actual` text NOT NULL,
	`workaround` text NOT NULL,
	`version` text NOT NULL,
	`platform` text NOT NULL,
	`trace` text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `feedback_reports_created_idx` ON `feedback_reports` (`created_at`);
