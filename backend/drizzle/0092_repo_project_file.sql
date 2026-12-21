ALTER TABLE `repos` ADD `actions` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `worktree_submodules` text;--> statement-breakpoint
CREATE TABLE `layout_command_approvals` (
	`repo_id` text NOT NULL,
	`kind` text NOT NULL,
	`command_hash` text NOT NULL,
	`approved_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`repo_id`, `kind`),
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `session_processes` ADD `env` text;--> statement-breakpoint
ALTER TABLE `session_processes` ADD `action_id` text;--> statement-breakpoint
ALTER TABLE `session_processes` ADD `role` text;--> statement-breakpoint
ALTER TABLE `session_processes` ADD `stop_on_settle` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `session_processes` ADD `preview_url` text;
