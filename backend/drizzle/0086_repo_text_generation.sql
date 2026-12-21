CREATE TABLE `repo_text_generation` (
	`repo_id` text PRIMARY KEY NOT NULL,
	`generator_id` text,
	`source_control_generator_id` text,
	`style` text,
	`custom_instructions` text,
	`title_instructions` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "repo_text_generation_style" CHECK("repo_text_generation"."style" IS NULL OR "repo_text_generation"."style" IN ('repo_conventions', 'conventional_commits', 'custom'))
);
