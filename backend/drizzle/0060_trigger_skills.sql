CREATE TABLE `job_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`report_id` text,
	`fix_id` text,
	`position` integer NOT NULL,
	`title` text NOT NULL,
	`instructions` text,
	`writes` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`summary` text,
	`started_at` text,
	`finished_at` text,
	FOREIGN KEY (`report_id`) REFERENCES `reports`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`fix_id`) REFERENCES `fixes`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "job_steps_status" CHECK("job_steps"."status" IN ('pending', 'running', 'done', 'skipped', 'failed')),
	CONSTRAINT "job_steps_one_job" CHECK(("job_steps"."report_id" IS NOT NULL) + ("job_steps"."fix_id" IS NOT NULL) = 1),
	CONSTRAINT "job_steps_writes_bool" CHECK("job_steps"."writes" IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_steps_report_idx` ON `job_steps` (`report_id`,`position`) WHERE "job_steps"."report_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `job_steps_fix_idx` ON `job_steps` (`fix_id`,`position`) WHERE "job_steps"."fix_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `trigger_helper_skills` (
	`id` text PRIMARY KEY NOT NULL,
	`trigger` text NOT NULL,
	`skill_id` text,
	`pack_id` text,
	`skill_name` text,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "trigger_helper_skills_one_kind" CHECK(("trigger_helper_skills"."skill_id" IS NOT NULL) + ("trigger_helper_skills"."pack_id" IS NOT NULL AND "trigger_helper_skills"."skill_name" IS NOT NULL) = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `trigger_helper_skills_one_idx` ON `trigger_helper_skills` (`trigger`,coalesce("skill_id", "pack_id" || '/' || "skill_name"));--> statement-breakpoint
CREATE TABLE `trigger_settings` (
	`trigger` text PRIMARY KEY NOT NULL,
	`skill_id` text,
	`branches` text DEFAULT '' NOT NULL,
	`jira_ticket` integer DEFAULT false NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "trigger_settings_trigger" CHECK("trigger_settings"."trigger" IN ('verify', 'fix', 'review_pr', 'check_reply', 'address_comments', 'thread_reply', 'session_message')),
	CONSTRAINT "trigger_settings_jira_ticket_bool" CHECK("trigger_settings"."jira_ticket" IN (0, 1)),
	CONSTRAINT "trigger_settings_chat_skill" CHECK("trigger_settings"."skill_id" IS NULL OR "trigger_settings"."trigger" NOT IN ('thread_reply', 'session_message'))
);
--> statement-breakpoint
ALTER TABLE `fixes` ADD `branches` text;--> statement-breakpoint
ALTER TABLE `fixes` ADD `jira_ticket` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `fixes` ADD `skill` text;--> statement-breakpoint
ALTER TABLE `reports` ADD `branches` text;--> statement-breakpoint
ALTER TABLE `reports` ADD `skill` text;--> statement-breakpoint
-- The Playbooks go: what they held moves to Custom Skills, Trigger settings, Helper skills and job steps first.
-- A Custom Skill may not take a Trigger skill's name: rename the ones that already do.
UPDATE `skills` SET `name` = `name` || '-custom' WHERE lower(`name`) IN ('monitor-log-verify','monitor-log-fix','pr-review','pr-reply-check','pr-comments-address') AND NOT EXISTS (SELECT 1 FROM `skills` AS `other` WHERE lower(`other`.`name`) = lower(`skills`.`name`) || '-custom');--> statement-breakpoint
UPDATE `skills` SET `name` = `name` || '-custom-2' WHERE lower(`name`) IN ('monitor-log-verify','monitor-log-fix','pr-review','pr-reply-check','pr-comments-address');--> statement-breakpoint
-- Each Playbook's name as a skill name: lowercase, every run of other characters one hyphen, none at either end.
CREATE TEMP TABLE `playbook_names` AS
WITH RECURSIVE `chars`(`id`, `i`, `src`, `out`) AS (
	SELECT `id`, 1, lower(`name`), '' FROM `playbooks`
	UNION ALL
	SELECT `id`, `i` + 1, `src`, `out` || CASE
		WHEN substr(`src`, `i`, 1) BETWEEN 'a' AND 'z' OR substr(`src`, `i`, 1) BETWEEN '0' AND '9' THEN substr(`src`, `i`, 1)
		WHEN `out` = '' OR substr(`out`, -1) = '-' THEN ''
		ELSE '-'
	END
	FROM `chars` WHERE `i` <= length(`src`)
)
SELECT `id` AS `playbook_id`, coalesce(nullif(rtrim(`out`, '-'), ''), 'playbook') AS `base`
FROM `chars` WHERE `i` > length(`src`);--> statement-breakpoint
-- The k-th Playbook of a name, oldest first, takes the k-th of `name`, `name-2`, `name-3`… that no Skill, Built-in
-- skill or other Playbook's name holds.
CREATE TEMP TABLE `playbook_moves` AS
WITH RECURSIVE `n`(`v`) AS (
	SELECT 1 UNION ALL SELECT `v` + 1 FROM `n` WHERE `v` < (SELECT count(*) FROM `playbooks`) + (SELECT count(*) FROM `skills`) + 30
),
`bases`(`base`) AS (SELECT DISTINCT `base` FROM `playbook_names`),
`free`(`base`, `v`, `name`) AS (
	SELECT `base`, `v`, CASE WHEN `v` = 1 THEN `base` ELSE `base` || '-' || `v` END
	FROM `bases`, `n`
	WHERE (CASE WHEN `v` = 1 THEN `base` ELSE `base` || '-' || `v` END) NOT IN (
		SELECT lower(`name`) FROM `skills`
		UNION ALL SELECT `base` FROM `bases` WHERE `v` > 1
		UNION ALL SELECT `value` FROM json_each('["caveman","caveman-commit","caveman-review","investigate-first","lean-build","migration","safe-refactor","surgical-patch","verify-and-stop","code-review","commit-message","grilling","humanizer","pr","refactor","retro","ship","spec","monitor-log-verify","monitor-log-fix","pr-review","pr-reply-check","pr-comments-address"]')
	)
),
`ranked_free` AS (SELECT `base`, `name`, row_number() OVER (PARTITION BY `base` ORDER BY `v`) AS `k` FROM `free`),
`ranked_playbooks` AS (
	SELECT `names`.`playbook_id`, `names`.`base`, row_number() OVER (PARTITION BY `names`.`base` ORDER BY `playbooks`.`created_at`, `playbooks`.`id`) AS `k`
	FROM `playbook_names` AS `names` JOIN `playbooks` ON `playbooks`.`id` = `names`.`playbook_id`
)
SELECT
	`ranked_playbooks`.`playbook_id`,
	`ranked_free`.`name`,
	lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + abs(random()) % 4, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))) AS `skill_id`
FROM `ranked_playbooks` JOIN `ranked_free` ON `ranked_free`.`base` = `ranked_playbooks`.`base` AND `ranked_free`.`k` = `ranked_playbooks`.`k`;--> statement-breakpoint
-- Each Playbook becomes a Custom Skill: its Rules, then each step as a numbered section, in order.
INSERT INTO `skills` (`id`, `name`, `description`, `instructions`, `created_at`, `updated_at`)
SELECT
	`moves`.`skill_id`,
	`moves`.`name`,
	'Made from the Playbook "' || `playbooks`.`name` || '" when Trigger skills replaced Playbooks. ' || coalesce(
		'It ran on ' || (
			SELECT group_concat(
				CASE `trigger`
					WHEN 'verify' THEN 'Verify' WHEN 'fix' THEN 'Fix' WHEN 'review_pr' THEN 'Review PR'
					WHEN 'check_reply' THEN 'Check reply' WHEN 'address_comments' THEN 'Address comments'
					WHEN 'thread_reply' THEN 'Reply in thread' ELSE 'Session message'
				END, ', '
				ORDER BY CASE `trigger`
					WHEN 'verify' THEN 1 WHEN 'fix' THEN 2 WHEN 'review_pr' THEN 3 WHEN 'check_reply' THEN 4
					WHEN 'address_comments' THEN 5 WHEN 'thread_reply' THEN 6 ELSE 7
				END
			)
			FROM `playbook_triggers` WHERE `playbook_triggers`.`playbook_id` = `playbooks`.`id`
		) || '.',
		'It ran on no Trigger.'
	),
	coalesce(nullif(trim(
		trim(`playbooks`.`rules`, char(32, 9, 10, 13)) || char(10) || char(10) || coalesce((
			SELECT group_concat(
				'## ' || (`key` + 1) || '. ' || json_extract(`value`, '$.title') || char(10) || char(10) || json_extract(`value`, '$.instructions'),
				char(10) || char(10)
				ORDER BY `key`
			)
			FROM json_each(`playbooks`.`steps`)
		), ''),
		char(32, 9, 10, 13)
	), ''), 'The Playbook "' || `playbooks`.`name` || '" had no rules and no steps.'),
	`playbooks`.`created_at`,
	`playbooks`.`updated_at`
FROM `playbook_moves` AS `moves` JOIN `playbooks` ON `playbooks`.`id` = `moves`.`playbook_id`;--> statement-breakpoint
-- A job or pull request Trigger that held a Playbook runs the Skill it became, with its Branch and Jira ticket.
INSERT INTO `trigger_settings` (`trigger`, `skill_id`, `branches`, `jira_ticket`)
SELECT
	`playbook_triggers`.`trigger`,
	`moves`.`skill_id`,
	CASE WHEN `playbook_triggers`.`trigger` IN ('verify', 'fix') THEN `playbooks`.`branches` ELSE '' END,
	CASE WHEN `playbook_triggers`.`trigger` = 'fix' THEN `playbooks`.`jira_ticket` ELSE 0 END
FROM `playbook_triggers`
JOIN `playbooks` ON `playbooks`.`id` = `playbook_triggers`.`playbook_id`
JOIN `playbook_moves` AS `moves` ON `moves`.`playbook_id` = `playbooks`.`id`
WHERE `playbook_triggers`.`trigger` NOT IN ('thread_reply', 'session_message');--> statement-breakpoint
-- The Skills a Playbook held become Helper skills of each Trigger it ran on; Session message holds none.
INSERT INTO `trigger_helper_skills` (`id`, `trigger`, `skill_id`)
SELECT
	lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + abs(random()) % 4, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
	`playbook_triggers`.`trigger`,
	`playbook_skills`.`skill_id`
FROM `playbook_triggers` JOIN `playbook_skills` ON `playbook_skills`.`playbook_id` = `playbook_triggers`.`playbook_id`
WHERE `playbook_triggers`.`trigger` <> 'session_message';--> statement-breakpoint
INSERT INTO `trigger_helper_skills` (`id`, `trigger`, `pack_id`, `skill_name`)
SELECT
	lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + abs(random()) % 4, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
	`playbook_triggers`.`trigger`,
	`playbook_builtin_skills`.`pack_id`,
	`playbook_builtin_skills`.`skill_name`
FROM `playbook_triggers` JOIN `playbook_builtin_skills` ON `playbook_builtin_skills`.`playbook_id` = `playbook_triggers`.`playbook_id`
WHERE `playbook_triggers`.`trigger` <> 'session_message';--> statement-breakpoint
-- Old links to a Playbook open the Skill it became; the notice names each Playbook, its Skill and the Triggers it ran on.
INSERT INTO `settings` (`key`, `value`)
SELECT 'triggers.playbook_skills', json_group_object(`playbook_id`, `skill_id`) FROM `playbook_moves` HAVING count(*) > 0;--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`)
SELECT 'triggers.migration_notice', json_group_array(json_object(
	'playbook', `playbooks`.`name`,
	'skill', `moves`.`name`,
	'triggers', (
		SELECT json_group_array(`trigger` ORDER BY CASE `trigger`
			WHEN 'verify' THEN 1 WHEN 'fix' THEN 2 WHEN 'review_pr' THEN 3 WHEN 'check_reply' THEN 4
			WHEN 'address_comments' THEN 5 WHEN 'thread_reply' THEN 6 ELSE 7
		END)
		FROM `playbook_triggers` WHERE `playbook_triggers`.`playbook_id` = `playbooks`.`id`
	)
) ORDER BY lower(`playbooks`.`name`))
FROM `playbook_moves` AS `moves` JOIN `playbooks` ON `playbooks`.`id` = `moves`.`playbook_id`
HAVING count(*) > 0;--> statement-breakpoint
DROP TABLE `playbook_moves`;--> statement-breakpoint
DROP TABLE `playbook_names`;--> statement-breakpoint
-- A job from before keeps its Playbook's step rows to read, and the Branch and Jira ticket it copied.
INSERT INTO `job_steps` (`id`, `report_id`, `fix_id`, `position`, `title`, `instructions`, `writes`, `status`, `summary`, `started_at`, `finished_at`)
SELECT `id`, `report_id`, `fix_id`, `position`, `title`, `instructions`, `writes`, `status`, `summary`, `started_at`, `finished_at` FROM `playbook_steps`;--> statement-breakpoint
UPDATE `reports` SET `branches` = `playbook_branches`;--> statement-breakpoint
UPDATE `fixes` SET `branches` = `playbook_branches`, `jira_ticket` = `playbook_jira_ticket`;--> statement-breakpoint
DROP TABLE `playbook_builtin_skills`;--> statement-breakpoint
DROP TABLE `playbook_skills`;--> statement-breakpoint
DROP TABLE `playbook_steps`;--> statement-breakpoint
DROP TABLE `playbook_triggers`;--> statement-breakpoint
DROP TABLE `playbooks`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_fixes` (
	`id` text PRIMARY KEY NOT NULL,
	`review_id` text NOT NULL,
	`session_id` text,
	`stage` text DEFAULT 'ticket' NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`jira_key` text,
	`jira_url` text,
	`ticket_skipped` text,
	`branch` text,
	`pr_number` integer,
	`pr_url` text,
	`error_message` text,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`finished_at` text,
	`skill` text,
	`playbook_name` text,
	`playbook_rules` text,
	`playbook_skills` text,
	`branches` text,
	`jira_ticket` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "fixes_skill_json" CHECK("__new_fixes"."skill" IS NULL OR json_valid("__new_fixes"."skill"))
);
--> statement-breakpoint
INSERT INTO `__new_fixes`("id", "review_id", "session_id", "stage", "status", "jira_key", "jira_url", "ticket_skipped", "branch", "pr_number", "pr_url", "error_message", "started_at", "finished_at", "skill", "playbook_name", "playbook_rules", "playbook_skills", "branches", "jira_ticket") SELECT "id", "review_id", "session_id", "stage", "status", "jira_key", "jira_url", "ticket_skipped", "branch", "pr_number", "pr_url", "error_message", "started_at", "finished_at", "skill", "playbook_name", "playbook_rules", "playbook_skills", "branches", "jira_ticket" FROM `fixes`;--> statement-breakpoint
DROP TABLE `fixes`;--> statement-breakpoint
ALTER TABLE `__new_fixes` RENAME TO `fixes`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `fixes_review_id_unique` ON `fixes` (`review_id`);--> statement-breakpoint
CREATE INDEX `fixes_session_idx` ON `fixes` (`session_id`);--> statement-breakpoint
CREATE TABLE `__new_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`alert_id` text NOT NULL,
	`version` integer NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`kind` text,
	`slug` text,
	`sdk_session_id` text,
	`steps` text DEFAULT '[]' NOT NULL,
	`replay` text,
	`root_cause` text,
	`proposed_fix` text,
	`diff` text,
	`markdown` text,
	`markdown_path` text,
	`error_message` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`started_at` text,
	`finished_at` text,
	`skill` text,
	`playbook_name` text,
	`playbook_rules` text,
	`playbook_skills` text,
	`branches` text,
	`scratch_path` text,
	FOREIGN KEY (`alert_id`) REFERENCES `alerts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "reports_steps_json" CHECK(json_valid("__new_reports"."steps")),
	CONSTRAINT "reports_replay_json" CHECK("__new_reports"."replay" IS NULL OR json_valid("__new_reports"."replay")),
	CONSTRAINT "reports_diff_json" CHECK("__new_reports"."diff" IS NULL OR json_valid("__new_reports"."diff")),
	CONSTRAINT "reports_skill_json" CHECK("__new_reports"."skill" IS NULL OR json_valid("__new_reports"."skill"))
);
--> statement-breakpoint
INSERT INTO `__new_reports`("id", "alert_id", "version", "status", "kind", "slug", "sdk_session_id", "steps", "replay", "root_cause", "proposed_fix", "diff", "markdown", "markdown_path", "error_message", "created_at", "started_at", "finished_at", "skill", "playbook_name", "playbook_rules", "playbook_skills", "branches", "scratch_path") SELECT "id", "alert_id", "version", "status", "kind", "slug", "sdk_session_id", "steps", "replay", "root_cause", "proposed_fix", "diff", "markdown", "markdown_path", "error_message", "created_at", "started_at", "finished_at", "skill", "playbook_name", "playbook_rules", "playbook_skills", "branches", "scratch_path" FROM `reports`;--> statement-breakpoint
DROP TABLE `reports`;--> statement-breakpoint
ALTER TABLE `__new_reports` RENAME TO `reports`;--> statement-breakpoint
CREATE UNIQUE INDEX `reports_one_running_idx` ON `reports` (`alert_id`) WHERE "reports"."status" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX `reports_alert_version` ON `reports` (`alert_id`,`version`);
