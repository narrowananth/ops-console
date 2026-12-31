CREATE TABLE `session_rounds` (
	`session_id` text PRIMARY KEY NOT NULL,
	`action` text NOT NULL,
	`head_sha` text NOT NULL,
	`threads` text,
	`commit_sha` text,
	`submitted_at` text,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "session_rounds_action" CHECK("action" IN ('address_comments', 'check_replies', 'review')),
	CONSTRAINT "session_rounds_threads_json" CHECK("threads" IS NULL OR json_valid("threads"))
) STRICT;
--> statement-breakpoint
INSERT INTO `session_rounds` (`session_id`, `action`, `head_sha`, `threads`, `commit_sha`, `submitted_at`)
SELECT `id`, `pr_action`, `pr_action_head_sha`, `pr_action_threads`, `pr_action_commit_sha`, `pr_action_submitted_at`
FROM `sessions` WHERE `pr_action` IS NOT NULL AND `pr_action_head_sha` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `__new_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`model` text NOT NULL,
	`effort` text NOT NULL,
	`access_mode` text NOT NULL,
	`interaction_mode` text DEFAULT 'default' NOT NULL,
	`account_id` text,
	`agent` text,
	`sdk_session_id` text,
	`codex_thread_id` text,
	`cursor_session_id` text,
	`last_run_agent` text,
	`harness` text,
	`last_run_harness` text,
	`context_tokens` text,
	`repo_id` text,
	`branch` text,
	`pr_number` integer,
	`extra_repo_ids` text,
	`alert_id` text,
	`state` text DEFAULT 'idle' NOT NULL,
	`last_message_preview` text,
	`run_started_at` text,
	`run_finished_at` text,
	`run_outcome` text,
	`run_subagents` text,
	`run_limit_since` text,
	`run_limit_resets_at` text,
	`spawned_by_session_id` text,
	`spawn` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_active_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`pinned_at` text,
	`pin_order` real,
	`active_order` real,
	`settled_at` text,
	`settled_by` text,
	`reopened_at` text,
	`archived_at` text,
	`read_at` text,
	`auto_settle` integer DEFAULT true NOT NULL,
	`side_chat_of` text,
	`goal` text,
	`workspace_mode` text DEFAULT 'worktree' NOT NULL,
	`model_options` text,
	FOREIGN KEY (`account_id`) REFERENCES `provider_accounts`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`alert_id`) REFERENCES `alerts`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`spawned_by_session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`side_chat_of`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "sessions_settled_by" CHECK("settled_by" IN ('operator', 'inactive', 'pull_request'))
);
--> statement-breakpoint
INSERT INTO `__new_sessions` (`id`, `kind`, `title`, `model`, `effort`, `access_mode`, `interaction_mode`, `account_id`, `agent`, `sdk_session_id`, `codex_thread_id`, `cursor_session_id`, `last_run_agent`, `harness`, `last_run_harness`, `context_tokens`, `repo_id`, `branch`, `pr_number`, `extra_repo_ids`, `alert_id`, `state`, `last_message_preview`, `run_started_at`, `run_finished_at`, `run_outcome`, `run_subagents`, `run_limit_since`, `run_limit_resets_at`, `spawned_by_session_id`, `spawn`, `created_at`, `last_active_at`, `pinned_at`, `pin_order`, `active_order`, `settled_at`, `settled_by`, `reopened_at`, `archived_at`, `read_at`, `auto_settle`, `side_chat_of`, `goal`, `workspace_mode`, `model_options`)
SELECT `id`, `kind`, `title`, `model`, `effort`, `access_mode`, `interaction_mode`, `account_id`, `agent`, `sdk_session_id`, `codex_thread_id`, `cursor_session_id`, `last_run_agent`, `harness`, `last_run_harness`, `context_tokens`, `repo_id`, `branch`, `pr_number`, `extra_repo_ids`, `alert_id`, `state`, `last_message_preview`, `run_started_at`, `run_finished_at`, `run_outcome`, `run_subagents`, `run_limit_since`, `run_limit_resets_at`, `spawned_by_session_id`, `spawn`, `created_at`, `last_active_at`, `pinned_at`, `pin_order`, `active_order`, `settled_at`, `settled_by`, `reopened_at`, `archived_at`, `read_at`, `auto_settle`, `side_chat_of`, `goal`, `workspace_mode`, `model_options`
FROM `sessions` ORDER BY rowid;
--> statement-breakpoint
DROP TABLE `sessions`;--> statement-breakpoint
ALTER TABLE `__new_sessions` RENAME TO `sessions`;--> statement-breakpoint
CREATE INDEX `sessions_active_idx` ON `sessions` ("last_active_at" DESC);--> statement-breakpoint
CREATE INDEX `sessions_alert_idx` ON `sessions` (`alert_id`);--> statement-breakpoint
CREATE INDEX `sessions_archived_idx` ON `sessions` (`archived_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_one_pr_review_idx` ON `sessions` (`repo_id`,`pr_number`) WHERE "sessions"."kind" = 'pr_review';--> statement-breakpoint
CREATE INDEX `sessions_repo_idx` ON `sessions` (`repo_id`,"last_active_at" DESC);--> statement-breakpoint
CREATE INDEX `sessions_run_outcome_idx` ON `sessions` (`run_outcome`);--> statement-breakpoint
CREATE INDEX `sessions_side_chat_idx` ON `sessions` (`side_chat_of`);--> statement-breakpoint
CREATE INDEX `sessions_spawned_by_idx` ON `sessions` (`spawned_by_session_id`);--> statement-breakpoint
CREATE INDEX `sessions_state_idx` ON `sessions` (`state`);
