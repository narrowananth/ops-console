CREATE TABLE `mcp_clients` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`redirect_uris` text DEFAULT '[]' NOT NULL,
	`access_hash` text,
	`access_expires_at` text,
	`refresh_hash` text,
	`approved_at` text,
	`last_used_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_clients_access_hash_unique` ON `mcp_clients` (`access_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_clients_refresh_hash_unique` ON `mcp_clients` (`refresh_hash`);
