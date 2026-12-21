CREATE TABLE `deleted_session_worktrees` (
	`path` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`repo_id` text NOT NULL,
	`branch` text,
	`title` text NOT NULL,
	`deleted_at` text NOT NULL,
	`last_activity_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `storage_cleanup_runs` (
	`trigger` text PRIMARY KEY NOT NULL,
	`finished_at` text NOT NULL,
	`report` text NOT NULL,
	CONSTRAINT "storage_cleanup_runs_trigger" CHECK("storage_cleanup_runs"."trigger" IN ('automatic', 'manual')),
	CONSTRAINT "storage_cleanup_runs_report_json" CHECK(json_valid("storage_cleanup_runs"."report"))
);
--> statement-breakpoint
ALTER TABLE `repos` ADD `worktree_cleanup` text;--> statement-breakpoint
ALTER TABLE `session_pull_requests` ADD `head_sha` text;--> statement-breakpoint
ALTER TABLE `session_pull_requests` ADD `state` text;
