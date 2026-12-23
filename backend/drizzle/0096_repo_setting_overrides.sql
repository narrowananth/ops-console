CREATE TABLE `repo_setting_overrides` (
	`repo_id` text NOT NULL,
	`setting_id` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`repo_id`, `setting_id`),
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `repo_setting_overrides` (`repo_id`, `setting_id`, `value`)
	SELECT `id`, 'worktree_cleanup', `worktree_cleanup` FROM `repos` WHERE `worktree_cleanup` IS NOT NULL AND json_valid(`worktree_cleanup`);--> statement-breakpoint
INSERT INTO `repo_setting_overrides` (`repo_id`, `setting_id`, `value`)
	SELECT `repo_id`, 'text_generation.generator_id', json_quote(`generator_id`) FROM `repo_text_generation` WHERE `generator_id` IS NOT NULL;--> statement-breakpoint
INSERT INTO `repo_setting_overrides` (`repo_id`, `setting_id`, `value`)
	SELECT `repo_id`, 'text_generation.source_control_generator_id', json_quote(`source_control_generator_id`) FROM `repo_text_generation` WHERE `source_control_generator_id` IS NOT NULL;--> statement-breakpoint
INSERT INTO `repo_setting_overrides` (`repo_id`, `setting_id`, `value`)
	SELECT `repo_id`, 'text_generation.style', json_quote(`style`) FROM `repo_text_generation` WHERE `style` IS NOT NULL;--> statement-breakpoint
INSERT INTO `repo_setting_overrides` (`repo_id`, `setting_id`, `value`)
	SELECT `repo_id`, 'text_generation.custom_instructions', json_quote(`custom_instructions`) FROM `repo_text_generation` WHERE `custom_instructions` IS NOT NULL;--> statement-breakpoint
INSERT INTO `repo_setting_overrides` (`repo_id`, `setting_id`, `value`)
	SELECT `repo_id`, 'text_generation.title_instructions', json_quote(`title_instructions`) FROM `repo_text_generation` WHERE `title_instructions` IS NOT NULL;--> statement-breakpoint
DROP TABLE `repo_text_generation`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `worktree_cleanup`;--> statement-breakpoint
INSERT INTO `repo_setting_overrides` (`repo_id`, `setting_id`, `value`)
	SELECT `id`, 'worktree_submodules', json_quote(`worktree_submodules`) FROM `repos` WHERE `worktree_submodules` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `worktree_submodules`;
