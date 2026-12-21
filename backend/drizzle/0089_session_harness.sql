ALTER TABLE `sessions` ADD `harness` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `last_run_harness` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `context_tokens` text;--> statement-breakpoint
UPDATE `sessions` SET `harness` = CASE `agent` WHEN 'codex' THEN 'codex' WHEN 'cursor' THEN 'cursor' ELSE 'claude' END WHERE `agent` IS NOT NULL;--> statement-breakpoint
UPDATE `sessions` SET `last_run_harness` = CASE `last_run_agent` WHEN 'codex' THEN 'codex' WHEN 'cursor' THEN 'cursor' ELSE 'claude' END WHERE `last_run_agent` IS NOT NULL;
