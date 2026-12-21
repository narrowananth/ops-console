ALTER TABLE `paired_devices` ADD `approved_at` text;--> statement-breakpoint
UPDATE `paired_devices` SET `approved_at` = `created_at`;
