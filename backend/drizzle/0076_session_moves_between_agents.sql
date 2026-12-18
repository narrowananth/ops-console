ALTER TABLE `sessions` ADD `codex_thread_id` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `last_run_agent` text;--> statement-breakpoint
UPDATE `sessions` SET `codex_thread_id` = `sdk_session_id`, `sdk_session_id` = NULL WHERE `agent` = 'codex';--> statement-breakpoint
UPDATE `sessions` SET `last_run_agent` = `agent`;