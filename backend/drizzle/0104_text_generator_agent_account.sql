-- An Agent account can be a text generator: a kind of its own and the account it writes with.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_text_generators` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`label` text,
	`base_url` text NOT NULL,
	`account_id` text,
	`model` text,
	`enabled` integer DEFAULT true NOT NULL,
	`has_key` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "text_generators_kind" CHECK("__new_text_generators"."kind" IN ('openai_compatible', 'anthropic', 'agent_account'))
);
--> statement-breakpoint
INSERT INTO `__new_text_generators`("id", "kind", "label", "base_url", "model", "enabled", "has_key", "created_at") SELECT "id", "kind", "label", "base_url", "model", "enabled", "has_key", "created_at" FROM `text_generators`;--> statement-breakpoint
DROP TABLE `text_generators`;--> statement-breakpoint
ALTER TABLE `__new_text_generators` RENAME TO `text_generators`;--> statement-breakpoint
PRAGMA foreign_keys=ON;
