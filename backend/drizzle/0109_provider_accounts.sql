ALTER TABLE `claude_accounts` RENAME TO `provider_accounts`;--> statement-breakpoint
CREATE TABLE `__new_provider_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`agent` text DEFAULT 'claude' NOT NULL,
	`label` text NOT NULL,
	`position` integer NOT NULL,
	`config_dir` text,
	`signed_in` integer DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`email` text,
	`plan` text,
	`last_checked_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`usage` text DEFAULT '{}' NOT NULL,
	`setup` text DEFAULT '{}' NOT NULL,
	CONSTRAINT "provider_accounts_signed_in_bool" CHECK("signed_in" IN (0, 1)),
	CONSTRAINT "provider_accounts_usage_json" CHECK(json_valid("usage")),
	CONSTRAINT "provider_accounts_setup_json" CHECK(json_valid("setup")),
	CONSTRAINT "provider_accounts_check_timeout" CHECK(coalesce(json_extract("setup", '$.checkTimeoutS') BETWEEN 5 AND 300, 1))
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_provider_accounts` (`id`, `agent`, `label`, `position`, `config_dir`, `signed_in`, `enabled`, `email`, `plan`, `last_checked_at`, `created_at`, `usage`, `setup`)
SELECT `id`, `agent`, `label`, `position`, `config_dir`, `signed_in`, `enabled`, `email`, `plan`, `last_checked_at`, `created_at`,
	json_patch('{}', json_object('seenAt', `usage_seen_at`, 'windows', json_object(
		'five_hour', json(CASE WHEN `five_hour_pct` IS NOT NULL THEN json_object('pct', `five_hour_pct`, 'resetsAt', `five_hour_resets_at`) END),
		'weekly', json(CASE WHEN `weekly_pct` IS NOT NULL THEN json_object('pct', `weekly_pct`, 'resetsAt', `weekly_resets_at`) END)))),
	json_patch('{}', json_object('program', `program`, 'checkTimeoutS', `check_timeout_s`, 'displayName', `display_name`, 'accentColor', `accent_color`, 'launchArgs', `launch_args`,
		'endpointBaseUrl', `endpoint_base_url`, 'endpointAuth', `endpoint_auth`,
		'endpointHasKey', json(CASE WHEN `endpoint_has_key` = 1 THEN 'true' END),
		'readUsage', json(CASE WHEN `read_usage` = 0 THEN 'false' END),
		'models', json((SELECT CASE WHEN count(*) > 0 THEN json_group_array(json_object('id', m.`model`, 'name', m.`name`, 'efforts', json(CASE WHEN json_valid(m.`efforts`) THEN m.`efforts` END)) ORDER BY m.`position`) END
			FROM `account_models` m WHERE m.`account_id` = `provider_accounts`.`id`))))
FROM `provider_accounts` ORDER BY rowid;
--> statement-breakpoint
DROP TABLE `account_models`;--> statement-breakpoint
DROP TABLE `provider_accounts`;--> statement-breakpoint
ALTER TABLE `__new_provider_accounts` RENAME TO `provider_accounts`;--> statement-breakpoint
CREATE UNIQUE INDEX `provider_accounts_config_dir_idx` ON `provider_accounts` (ifnull("config_dir", ''));--> statement-breakpoint
CREATE INDEX `provider_accounts_agent_idx` ON `provider_accounts` (`agent`,`position`);--> statement-breakpoint
CREATE TABLE `provider_variables` (
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`value` text,
	`secret` integer DEFAULT 0 NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`account_id`, `name`),
	FOREIGN KEY (`account_id`) REFERENCES `provider_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "provider_variables_secret_bool" CHECK("provider_variables"."secret" IN (0, 1)),
	CONSTRAINT "provider_variables_secret_value" CHECK(("provider_variables"."secret" = 1 AND "provider_variables"."value" IS NULL) OR ("provider_variables"."secret" = 0 AND "provider_variables"."value" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `provider_variables` (`account_id`, `name`, `value`, `secret`, `position`) SELECT `account_id`, `name`, `value`, `secret`, `position` FROM `account_variables`;--> statement-breakpoint
DROP TABLE `account_variables`;--> statement-breakpoint
ALTER TABLE `removed_claude_accounts` RENAME TO `removed_provider_accounts`;--> statement-breakpoint
ALTER TABLE `sessions` ADD COLUMN `spawn` text;--> statement-breakpoint
UPDATE `sessions` SET `spawn` = json_patch(json_object('callId', `spawn_call_id`, 'role', `spawn_role`), json_object('result', `spawn_result`, 'resultAt', `spawn_result_at`, 'deliveredAt', `spawn_delivered_at`))
WHERE `spawn_call_id` IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `spawn_call_id`;--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `spawn_role`;--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `spawn_result`;--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `spawn_result_at`;--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `spawn_delivered_at`;--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `trusted_clis`;--> statement-breakpoint
ALTER TABLE `repos` ADD COLUMN `preferences` text DEFAULT '{}' NOT NULL CONSTRAINT "repos_preferences_json" CHECK(json_valid("preferences"));--> statement-breakpoint
UPDATE `repos` SET `preferences` = json_patch('{}', json_object('issueTrackerUrl', `issue_tracker_url`, 'actions', json(CASE WHEN json_valid(`actions`) THEN `actions` END), 'color', `color`, 'icon', `icon`,
	'pinnedAt', `pinned_at`, 'hiddenAt', `hidden_at`, 'groupName', `group_name`, 'autoPull', json(CASE WHEN `auto_pull` = 1 THEN 'true' END), 'defaultAccessMode', `default_access_mode`));
--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `issue_tracker_url`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `actions`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `color`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `icon`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `pinned_at`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `hidden_at`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `group_name`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `auto_pull`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `default_access_mode`;--> statement-breakpoint
INSERT INTO `repo_setting_overrides` (`repo_id`, `setting_id`, `value`, `updated_at`)
SELECT `repo_id`, 'session_defaults.model', json_quote(`model`), `updated_at` FROM `repo_session_defaults` WHERE `model` IS NOT NULL
ON CONFLICT(`repo_id`, `setting_id`) DO UPDATE SET `value` = excluded.`value`, `updated_at` = excluded.`updated_at`;
--> statement-breakpoint
INSERT INTO `repo_setting_overrides` (`repo_id`, `setting_id`, `value`, `updated_at`)
SELECT `repo_id`, 'session_defaults.effort', json_quote(`effort`), `updated_at` FROM `repo_session_defaults` WHERE `effort` IS NOT NULL
ON CONFLICT(`repo_id`, `setting_id`) DO UPDATE SET `value` = excluded.`value`, `updated_at` = excluded.`updated_at`;
--> statement-breakpoint
DROP TABLE `repo_session_defaults`;--> statement-breakpoint
CREATE TABLE `mcp_server_states` (
	`name` text PRIMARY KEY NOT NULL,
	`disabled` integer DEFAULT 0 NOT NULL,
	`removed` text,
	CONSTRAINT "mcp_server_states_disabled_bool" CHECK("disabled" IN (0, 1)),
	CONSTRAINT "mcp_server_states_removed_json" CHECK("removed" IS NULL OR json_valid("removed"))
) STRICT;
--> statement-breakpoint
INSERT INTO `mcp_server_states` (`name`, `removed`) SELECT `name`, json_object('scope', `scope`, 'transport', `transport`, 'target', `target`) FROM `removed_mcp_servers`;--> statement-breakpoint
INSERT INTO `mcp_server_states` (`name`, `disabled`) SELECT `name`, 1 FROM `disabled_mcp_servers` WHERE true ON CONFLICT(`name`) DO UPDATE SET `disabled` = 1;--> statement-breakpoint
DROP TABLE `removed_mcp_servers`;--> statement-breakpoint
DROP TABLE `disabled_mcp_servers`;--> statement-breakpoint
CREATE TABLE `__new_action_log` (
	`id` text PRIMARY KEY NOT NULL,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`actor` text NOT NULL,
	`kind` text NOT NULL,
	`session_id` text,
	`target` text NOT NULL,
	`command` text NOT NULL,
	`outcome` text DEFAULT 'pending' NOT NULL,
	`error_message` text,
	`finished_at` text,
	`connection_id` text,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE set null
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_action_log` (rowid, `id`, `at`, `actor`, `kind`, `session_id`, `target`, `command`, `outcome`, `error_message`, `finished_at`, `connection_id`) SELECT rowid, `id`, `at`, `actor`, `kind`, `session_id`, `target`, `command`, `outcome`, `error_message`, `finished_at`, `connection_id` FROM `action_log` ORDER BY rowid;--> statement-breakpoint
DROP TABLE `action_log`;--> statement-breakpoint
ALTER TABLE `__new_action_log` RENAME TO `action_log`;--> statement-breakpoint
CREATE INDEX `action_log_at_idx` ON `action_log` ("at" DESC);--> statement-breakpoint
CREATE INDEX `action_log_session_idx` ON `action_log` (`session_id`,`at`);--> statement-breakpoint
CREATE INDEX `action_log_connection_idx` ON `action_log` (`connection_id`);--> statement-breakpoint
CREATE TABLE `__new_health_checks` (
	`id` integer PRIMARY KEY NOT NULL,
	`target` text NOT NULL,
	`target_id` text NOT NULL,
	`status` text NOT NULL,
	`detail` text,
	`latency_ms` integer,
	`checked_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_health_checks` (`target`, `target_id`, `status`, `detail`, `latency_ms`, `checked_at`) SELECT `target`, `target_id`, `status`, `detail`, `latency_ms`, `checked_at` FROM `health_checks` ORDER BY rowid;--> statement-breakpoint
DROP TABLE `health_checks`;--> statement-breakpoint
ALTER TABLE `__new_health_checks` RENAME TO `health_checks`;--> statement-breakpoint
CREATE INDEX `health_checks_target_idx` ON `health_checks` (`target`,`target_id`,`checked_at`,`status`);--> statement-breakpoint
CREATE INDEX `health_checks_checked_idx` ON `health_checks` (`checked_at`);--> statement-breakpoint
ALTER TABLE `approvals` DROP COLUMN `trust_cli`;--> statement-breakpoint
ALTER TABLE `agent_comments` DROP COLUMN `posted_at`;--> statement-breakpoint
ALTER TABLE `pr_viewed_files` DROP COLUMN `viewed_at`;--> statement-breakpoint
ALTER TABLE `installed_skill_packs` DROP COLUMN `installed_at`;--> statement-breakpoint
ALTER TABLE `push_hook_approvals` DROP COLUMN `approved_at`;--> statement-breakpoint
DROP TABLE `imported_sessions`;
