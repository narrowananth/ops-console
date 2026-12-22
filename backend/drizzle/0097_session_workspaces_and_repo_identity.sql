ALTER TABLE `sessions` ADD `workspace_mode` text DEFAULT 'worktree' NOT NULL;--> statement-breakpoint
ALTER TABLE `repos` ADD `color` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `icon` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `pinned_at` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `hidden_at` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `group_name` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `auto_pull` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `repos` ADD `default_workspace_mode` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `default_access_mode` text;--> statement-breakpoint
CREATE TABLE `push_hook_approvals` (
	`repo_id` text PRIMARY KEY NOT NULL,
	`digest` text NOT NULL,
	`approved_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
