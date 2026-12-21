CREATE TABLE `queued_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`text` text NOT NULL,
	`position` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `queued_messages_session_idx` ON `queued_messages` (`session_id`,`position`);--> statement-breakpoint
INSERT INTO `queued_messages` (`id`, `session_id`, `text`, `position`, `created_at`) SELECT lower(hex(randomblob(16))), `id`, `queued_text`, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM `sessions` WHERE `queued_text` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `queued_text`;