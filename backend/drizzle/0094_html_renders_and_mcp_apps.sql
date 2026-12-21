CREATE TABLE `html_renders` (
	`call_id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`title` text NOT NULL,
	`height` integer NOT NULL,
	`heights` text DEFAULT '[]' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `html_renders_session_idx` ON `html_renders` (`session_id`);--> statement-breakpoint
CREATE TABLE `mcp_apps` (
	`call_id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`server` text NOT NULL,
	`tool` text NOT NULL,
	`resource_uri` text NOT NULL,
	`csp` text,
	`permissions` text DEFAULT '[]' NOT NULL,
	`prefers_border` integer,
	`tool_input` text DEFAULT '{}' NOT NULL,
	`tool_result` text,
	`model_context` text,
	`model_context_at` text,
	`delivered_context` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mcp_apps_session_idx` ON `mcp_apps` (`session_id`);
