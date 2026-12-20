CREATE TABLE `text_generators` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`label` text,
	`base_url` text NOT NULL,
	`model` text,
	`enabled` integer DEFAULT true NOT NULL,
	`has_key` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "text_generators_kind" CHECK("text_generators"."kind" IN ('openai_compatible', 'anthropic'))
);
