ALTER TABLE `claude_accounts` ADD `display_name` text;--> statement-breakpoint
ALTER TABLE `claude_accounts` ADD `accent_color` text;--> statement-breakpoint
ALTER TABLE `claude_accounts` ADD `launch_args` text;--> statement-breakpoint
ALTER TABLE `claude_accounts` ADD `endpoint_base_url` text;--> statement-breakpoint
ALTER TABLE `claude_accounts` ADD `endpoint_auth` text;--> statement-breakpoint
ALTER TABLE `claude_accounts` ADD `endpoint_has_key` integer DEFAULT false NOT NULL;
