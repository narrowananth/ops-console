CREATE TABLE `issue_tracker_accounts` (
	`kind` text NOT NULL,
	`account` text NOT NULL,
	`email` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`kind`, `account`)
);
--> statement-breakpoint
CREATE TABLE `session_issues` (
	`session_id` text NOT NULL,
	`repo_id` text NOT NULL,
	`key` text NOT NULL,
	`tracker` text NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`session_id`, `repo_id`, `key`),
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `session_issues_issue_idx` ON `session_issues` (`repo_id`,`key`);
