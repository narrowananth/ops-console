CREATE TABLE `servers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`address` text NOT NULL,
	`port` integer,
	`user` text,
	`auth` text NOT NULL,
	`key_path` text,
	`access` text NOT NULL,
	`host_key` text,
	`seen_host_key` text,
	`status` text DEFAULT 'off' NOT NULL,
	`status_detail` text,
	`latency_ms` integer,
	`last_checked_at` text,
	`overview` text,
	`overview_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "servers_overview_json" CHECK("servers"."overview" is null or json_valid("servers"."overview"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `servers_name_unique` ON `servers` (`name`);--> statement-breakpoint
ALTER TABLE `connections` ADD `server_id` text REFERENCES servers(id);--> statement-breakpoint
ALTER TABLE `connections` ADD `container` text;
--> statement-breakpoint
CREATE TABLE `server_samples` (
	`server_id` text NOT NULL,
	`at` text NOT NULL,
	`cpu_percent` real,
	`memory_percent` real,
	`disk_percent` real,
	`load` real,
	`received` real,
	`sent` real,
	PRIMARY KEY(`server_id`, `at`),
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade
);
