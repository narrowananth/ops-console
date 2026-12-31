CREATE TABLE `runs` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`started_at` text NOT NULL,
	`account_id` text,
	`purpose` text,
	`finished_at` text,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`tokens` integer DEFAULT 0 NOT NULL,
	`ended_at` text,
	`outcome` text,
	`session_title` text,
	`session_kind` text,
	`failure_class` text,
	`failure` text,
	`tool_calls` text,
	`breakdown` text,
	CONSTRAINT "runs_ended" CHECK(("runs"."ended_at" IS NULL) = ("runs"."outcome" IS NULL))
);
--> statement-breakpoint
INSERT INTO `runs` (`id`, `session_id`, `started_at`, `account_id`, `purpose`, `finished_at`, `cost_usd`, `tokens`, `ended_at`, `outcome`, `session_title`, `session_kind`, `failure_class`, `failure`, `breakdown`)
SELECT coalesce(o.`id`, u.`id`, lower(hex(randomblob(16)))), k.`session_id`, k.`run_started_at`,
	CASE WHEN u.`id` IS NULL THEN o.`account_id` ELSE u.`account_id` END,
	coalesce(u.`purpose`, nullif(o.`purpose`, '')),
	u.`finished_at`, coalesce(u.`cost_usd`, 0), coalesce(u.`tokens`, 0),
	o.`ended_at`, o.`outcome`, o.`session_title`, o.`session_kind`, o.`failure_class`,
	CASE WHEN o.`failure_class` IS NOT NULL THEN json_object('message', o.`message`, 'code', o.`code`, 'retryable', json(CASE o.`retryable` WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END), 'resetsAt', o.`resets_at`, 'failedTool', o.`failed_tool`, 'failedAgentId', o.`failed_agent_id`) END,
	u.`breakdown`
FROM (
	SELECT `session_id`, `run_started_at` FROM `run_usage`
	UNION SELECT `session_id`, `run_started_at` FROM `run_outcomes`
	UNION SELECT `session_id`, `run_started_at` FROM `run_steps`
	UNION SELECT `session_id`, `run_started_at` FROM `run_agents`
) k
LEFT JOIN `run_usage` u ON u.`session_id` = k.`session_id` AND u.`run_started_at` = k.`run_started_at`
LEFT JOIN `run_outcomes` o ON o.`session_id` = k.`session_id` AND o.`run_started_at` = k.`run_started_at`
ORDER BY k.`run_started_at`, k.`session_id`;
--> statement-breakpoint
CREATE UNIQUE INDEX `runs_session_started` ON `runs` (`session_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `__new_run_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`agent_id` text,
	`tool` text NOT NULL,
	`summary` text NOT NULL,
	`phase` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`waited_ms` integer DEFAULT 0 NOT NULL,
	`ok` integer,
	`error` text,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_run_steps` (`id`, `run_id`, `agent_id`, `tool`, `summary`, `phase`, `started_at`, `finished_at`, `waited_ms`, `ok`, `error`)
SELECT s.`id`, r.`id`, s.`agent_id`, s.`tool`, s.`summary`, s.`phase`, s.`started_at`, s.`finished_at`, s.`waited_ms`, s.`ok`, s.`error`
FROM `run_steps` s CROSS JOIN `runs` r ON r.`session_id` = s.`session_id` AND r.`started_at` = s.`run_started_at`
ORDER BY s.rowid;
--> statement-breakpoint
DROP TABLE `run_steps`;--> statement-breakpoint
ALTER TABLE `__new_run_steps` RENAME TO `run_steps`;--> statement-breakpoint
CREATE INDEX `run_steps_run_idx` ON `run_steps` (`run_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `run_steps_started_idx` ON `run_steps` (`started_at`);--> statement-breakpoint
UPDATE `runs` SET `tool_calls` = (
	SELECT json_group_array(json_object('agentId', `agent_id`, 'tool', `tool`, 'calls', `calls`, 'failed', `failed`, 'ms', `ms`, 'waitedCalls', `waited_calls`, 'waitedMs', `waited`)) FROM (
		SELECT `agent_id`, `tool`, count(*) AS `calls`,
			sum(CASE WHEN `ok` = 0 AND coalesce(`error`, '') NOT IN ('stopped', 'no result', 'the console restarted') THEN 1 ELSE 0 END) AS `failed`,
			sum(CASE WHEN `finished_at` IS NOT NULL THEN max(0, (julianday(`finished_at`) - julianday(`started_at`)) * 86400000 - `waited_ms`) ELSE 0 END) AS `ms`,
			sum(CASE WHEN `waited_ms` > 0 THEN 1 ELSE 0 END) AS `waited_calls`, sum(`waited_ms`) AS `waited`
		FROM `run_steps` WHERE `run_id` = `runs`.`id` GROUP BY `agent_id`, `tool`))
WHERE `ended_at` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `run_steps_tool_idx` ON `run_steps` (`tool`,`started_at`);--> statement-breakpoint
CREATE TABLE `__new_run_agents` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`task_id` text NOT NULL,
	`parent_id` text,
	`type` text,
	`description` text NOT NULL,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`error` text,
	`tool_use_id` text,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_run_agents` (`id`, `run_id`, `task_id`, `parent_id`, `type`, `description`, `status`, `started_at`, `finished_at`, `error`, `tool_use_id`)
SELECT a.`id`, r.`id`, a.`task_id`, a.`parent_id`, a.`type`, a.`description`, a.`status`, a.`started_at`, a.`finished_at`, a.`error`, a.`tool_use_id`
FROM `run_agents` a CROSS JOIN `runs` r ON r.`session_id` = a.`session_id` AND r.`started_at` = a.`run_started_at`
ORDER BY a.rowid;
--> statement-breakpoint
DROP TABLE `run_agents`;--> statement-breakpoint
ALTER TABLE `__new_run_agents` RENAME TO `run_agents`;--> statement-breakpoint
CREATE UNIQUE INDEX `run_agents_task` ON `run_agents` (`run_id`,`task_id`);--> statement-breakpoint
CREATE INDEX `run_agents_started_idx` ON `run_agents` (`started_at`);--> statement-breakpoint
CREATE INDEX `run_agents_call_idx` ON `run_agents` (`tool_use_id`);--> statement-breakpoint
DROP TABLE `run_usage`;--> statement-breakpoint
DROP TABLE `run_outcomes`;--> statement-breakpoint
CREATE INDEX `runs_finished_idx` ON `runs` (`finished_at`);--> statement-breakpoint
CREATE INDEX `runs_ended_idx` ON `runs` (`ended_at`);--> statement-breakpoint
CREATE INDEX `runs_age_idx` ON `runs` (coalesce("ended_at", "finished_at", "started_at"));--> statement-breakpoint
CREATE TABLE `alert_samples` (
	`alert_id` text PRIMARY KEY NOT NULL,
	`source_query` text NOT NULL,
	`samples` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`alert_id`) REFERENCES `alerts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "alert_samples_json" CHECK(json_valid("alert_samples"."samples") AND json_type("alert_samples"."samples") = 'array' AND json_array_length("alert_samples"."samples") <= 25)
);
--> statement-breakpoint
INSERT INTO `alert_samples` (`alert_id`, `source_query`, `samples`) SELECT `id`, `source_query`, `samples` FROM `alerts` ORDER BY rowid;--> statement-breakpoint
CREATE TABLE `__new_alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`route_id` text NOT NULL,
	`connector` text DEFAULT 'datadog' NOT NULL,
	`fingerprint` text NOT NULL,
	`http_status` integer,
	`source` text DEFAULT 'scan' NOT NULL,
	`severity` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`event_count` integer NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`resolved_at` text,
	`cleared_at` text,
	`regression_count` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`title` text NOT NULL,
	`log_line` text NOT NULL,
	FOREIGN KEY (`route_id`) REFERENCES `routes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_alerts` (`id`, `route_id`, `connector`, `fingerprint`, `http_status`, `source`, `severity`, `status`, `event_count`, `first_seen_at`, `last_seen_at`, `resolved_at`, `cleared_at`, `regression_count`, `created_at`, `updated_at`, `title`, `log_line`)
SELECT `id`, `route_id`, `connector`, `fingerprint`, `http_status`, `source`, `severity`, `status`, `event_count`, `first_seen_at`, `last_seen_at`, `resolved_at`, `cleared_at`, `regression_count`, `created_at`, `updated_at`, `title`, `log_line` FROM `alerts` ORDER BY rowid;
--> statement-breakpoint
DROP TABLE `alerts`;--> statement-breakpoint
ALTER TABLE `__new_alerts` RENAME TO `alerts`;--> statement-breakpoint
CREATE UNIQUE INDEX `alerts_fingerprint_unique` ON `alerts` (`fingerprint`);--> statement-breakpoint
CREATE INDEX `alerts_status_idx` ON `alerts` (`status`,"last_seen_at" DESC);--> statement-breakpoint
CREATE INDEX `alerts_route_idx` ON `alerts` (`route_id`,`status`);--> statement-breakpoint
CREATE INDEX `alerts_summary_idx` ON `alerts` (`status`,`http_status`);--> statement-breakpoint
CREATE TABLE `__new_scan_route_results` (
	`route_id` text NOT NULL,
	`scanned_at` text NOT NULL,
	`scan_id` text NOT NULL,
	`error_count` integer NOT NULL,
	`state` text NOT NULL,
	PRIMARY KEY(`route_id`, `scanned_at` DESC, `scan_id`),
	FOREIGN KEY (`scan_id`) REFERENCES `scans`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`route_id`) REFERENCES `routes`(`id`) ON UPDATE no action ON DELETE cascade
) WITHOUT ROWID;
--> statement-breakpoint
INSERT INTO `__new_scan_route_results` (`route_id`, `scanned_at`, `scan_id`, `error_count`, `state`)
SELECT `route_id`, `scanned_at`, `scan_id`, `error_count`, `state` FROM `scan_route_results` ORDER BY `route_id`, `scanned_at` DESC, `scan_id`;
--> statement-breakpoint
DROP TABLE `scan_route_results`;--> statement-breakpoint
ALTER TABLE `__new_scan_route_results` RENAME TO `scan_route_results`;--> statement-breakpoint
CREATE UNIQUE INDEX `scan_route_results_scan_route` ON `scan_route_results` (`scan_id`,`route_id`);--> statement-breakpoint
ALTER TABLE `session_checkpoints` ADD COLUMN `repo_id` text REFERENCES `repos`(`id`) ON DELETE cascade;--> statement-breakpoint
DROP INDEX `session_checkpoints_ordinal`;--> statement-breakpoint
INSERT INTO `session_checkpoints` (`id`, `session_id`, `repo_id`, `ordinal`, `status`, `commit_sha`, `files`, `created_at`)
SELECT `id`, `session_id`, `repo_id`, `ordinal`, `status`, `commit_sha`, `files`, `created_at` FROM `opened_repo_checkpoints` ORDER BY rowid;
--> statement-breakpoint
DROP TABLE `opened_repo_checkpoints`;--> statement-breakpoint
CREATE UNIQUE INDEX `session_checkpoints_ordinal` ON `session_checkpoints` (`session_id`,`ordinal`) WHERE "session_checkpoints"."repo_id" IS NULL;--> statement-breakpoint
CREATE INDEX `session_checkpoints_session_idx` ON `session_checkpoints` (`session_id`,`ordinal`);--> statement-breakpoint
CREATE UNIQUE INDEX `session_checkpoints_repo_ordinal` ON `session_checkpoints` (`session_id`,`repo_id`,`ordinal`) WHERE "session_checkpoints"."repo_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `group_id`;--> statement-breakpoint
DROP TABLE `session_groups`;
