CREATE TABLE `sign_ins` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`user_agent` text,
	`dpop_jkt` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`revoked_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sign_ins_token_hash_unique` ON `sign_ins` (`token_hash`);--> statement-breakpoint
CREATE TABLE `pairing_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`secret_hash` text NOT NULL,
	`typed_hash` text NOT NULL,
	`scopes` text NOT NULL,
	`label` text,
	`address` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pairing_codes_secret_hash_unique` ON `pairing_codes` (`secret_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `pairing_codes_typed_hash_unique` ON `pairing_codes` (`typed_hash`);--> statement-breakpoint
CREATE TABLE `script_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`scopes` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	`last_used_at` text,
	`revoked_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `script_tokens_token_hash_unique` ON `script_tokens` (`token_hash`);--> statement-breakpoint
ALTER TABLE `paired_devices` ADD `dpop_jkt` text;--> statement-breakpoint
UPDATE `paired_devices` SET `scopes` = replace(`scopes`, '"settings"', '"settings","accounts","updates","diagnostics"') WHERE `scopes` LIKE '%"settings"%';--> statement-breakpoint
UPDATE `paired_devices` SET `scopes` = replace(`scopes`, '"terminal"', '"terminal","browser"') WHERE `scopes` LIKE '%"terminal"%';
