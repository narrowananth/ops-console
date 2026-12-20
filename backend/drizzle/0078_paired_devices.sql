CREATE TABLE `paired_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`scopes` text NOT NULL,
	`route` text NOT NULL,
	`user_agent` text,
	`last_address` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`revoked_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `paired_devices_token_hash_unique` ON `paired_devices` (`token_hash`);--> statement-breakpoint
CREATE INDEX `paired_devices_seen_idx` ON `paired_devices` (`last_seen_at`);