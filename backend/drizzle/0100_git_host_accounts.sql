CREATE TABLE `git_host_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`host` text NOT NULL,
	`server` text NOT NULL,
	`login` text,
	`auth` text NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `repos` ADD `host_server` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `host_account_id` text REFERENCES git_host_accounts(id) ON DELETE set null;--> statement-breakpoint
CREATE TABLE `pr_viewed_files` (
	`repo_id` text NOT NULL,
	`pr_number` integer NOT NULL,
	`path` text NOT NULL,
	`viewed_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`repo_id`, `pr_number`, `path`),
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `pr_saved_views` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`filters` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
