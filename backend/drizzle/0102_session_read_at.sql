ALTER TABLE `sessions` ADD `read_at` text;--> statement-breakpoint
UPDATE `sessions` SET `read_at` = COALESCE(`run_finished_at`, `created_at`);
