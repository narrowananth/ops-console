ALTER TABLE `claude_accounts` ADD `agent` text DEFAULT 'claude' NOT NULL CONSTRAINT "claude_accounts_agent" CHECK("agent" IN ('claude', 'codex'));--> statement-breakpoint
CREATE INDEX `claude_accounts_agent_idx` ON `claude_accounts` (`agent`,`position`);--> statement-breakpoint
ALTER TABLE `removed_claude_accounts` ADD `agent` text DEFAULT 'claude' NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` ADD `agent` text;--> statement-breakpoint
UPDATE `sessions` SET `agent` = 'claude' WHERE `sdk_session_id` IS NOT NULL OR `run_started_at` IS NOT NULL;
