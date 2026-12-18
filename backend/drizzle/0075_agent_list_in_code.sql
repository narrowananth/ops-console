CREATE TABLE `__new_claude_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`config_dir` text,
	`position` integer NOT NULL,
	`signed_in` integer DEFAULT 0 NOT NULL,
	`email` text,
	`plan` text,
	`five_hour_pct` real,
	`five_hour_resets_at` text,
	`weekly_pct` real,
	`weekly_resets_at` text,
	`usage_seen_at` text,
	`last_checked_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`agent` text DEFAULT 'claude' NOT NULL,
	CONSTRAINT "claude_accounts_signed_in_bool" CHECK("signed_in" IN (0, 1))
) STRICT;--> statement-breakpoint
INSERT INTO `__new_claude_accounts`("id", "label", "config_dir", "position", "signed_in", "email", "plan", "five_hour_pct", "five_hour_resets_at", "weekly_pct", "weekly_resets_at", "usage_seen_at", "last_checked_at", "created_at", "enabled", "agent") SELECT "id", "label", "config_dir", "position", "signed_in", "email", "plan", "five_hour_pct", "five_hour_resets_at", "weekly_pct", "weekly_resets_at", "usage_seen_at", "last_checked_at", "created_at", "enabled", "agent" FROM `claude_accounts`;--> statement-breakpoint
DROP TABLE `claude_accounts`;--> statement-breakpoint
ALTER TABLE `__new_claude_accounts` RENAME TO `claude_accounts`;--> statement-breakpoint
CREATE UNIQUE INDEX `claude_accounts_config_dir_idx` ON `claude_accounts` (ifnull("config_dir", ''));--> statement-breakpoint
CREATE INDEX `claude_accounts_agent_idx` ON `claude_accounts` (`agent`,`position`);
