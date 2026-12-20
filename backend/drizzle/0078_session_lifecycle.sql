ALTER TABLE `sessions` ADD `pinned_at` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `pin_order` real;--> statement-breakpoint
ALTER TABLE `sessions` ADD `active_order` real;--> statement-breakpoint
ALTER TABLE `sessions` ADD `settled_at` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `settled_by` text CONSTRAINT "sessions_settled_by" CHECK("settled_by" IN ('operator', 'inactive', 'pull_request'));--> statement-breakpoint
ALTER TABLE `sessions` ADD `reopened_at` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `snoozed_at` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `snoozed_until` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `archived_at` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `auto_settle` integer DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX `sessions_archived_idx` ON `sessions` (`archived_at`);
