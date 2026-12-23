DROP TABLE IF EXISTS `text_generators`;--> statement-breakpoint
DROP TABLE IF EXISTS `deleted_session_worktrees`;--> statement-breakpoint
DROP TABLE IF EXISTS `storage_cleanup_runs`;--> statement-breakpoint
DROP TABLE IF EXISTS `layout_command_approvals`;--> statement-breakpoint
DROP TABLE IF EXISTS `paired_devices`;--> statement-breakpoint
DROP INDEX IF EXISTS `sessions_group_idx`;--> statement-breakpoint
UPDATE `sessions` SET `group_id` = NULL;--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `group_order`;--> statement-breakpoint
DELETE FROM `session_groups`;--> statement-breakpoint
DELETE FROM `settings` WHERE `key` IN ('text_generation', 'worktree_cleanup', 'worktree_submodules', 'branch_naming', 'default_workspace_mode', 'remote_access', 'environment', 'devices', 'device_sources', 'session_groups', 'onepassword_account');--> statement-breakpoint
DELETE FROM `repo_setting_overrides` WHERE `setting_id` LIKE 'text_generation.%' OR `setting_id` IN ('worktree_cleanup', 'worktree_submodules');--> statement-breakpoint
DELETE FROM `action_log` WHERE `kind` = 'access';
