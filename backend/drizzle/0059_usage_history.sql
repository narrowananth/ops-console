CREATE TABLE `run_daily` (
	`day` text NOT NULL,
	`account_id` text NOT NULL,
	`purpose` text NOT NULL,
	`session_kind` text NOT NULL,
	`outcome` text NOT NULL,
	`runs` integer DEFAULT 0 NOT NULL,
	`subagents` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `account_id`, `purpose`, `session_kind`, `outcome`)
);
--> statement-breakpoint
CREATE TABLE `run_outcomes` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`session_title` text NOT NULL,
	`session_kind` text NOT NULL,
	`run_started_at` text NOT NULL,
	`ended_at` text NOT NULL,
	`account_id` text,
	`purpose` text NOT NULL,
	`outcome` text NOT NULL,
	`failure_class` text,
	`message` text,
	`code` text,
	`retryable` integer,
	`resets_at` text,
	`failed_tool` text,
	`failed_agent_id` text
);
--> statement-breakpoint
CREATE INDEX `run_outcomes_ended_idx` ON `run_outcomes` (`ended_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `run_outcomes_run` ON `run_outcomes` (`session_id`,`run_started_at`);--> statement-breakpoint
CREATE TABLE `usage_daily` (
	`day` text NOT NULL,
	`account_id` text NOT NULL,
	`model` text NOT NULL,
	`purpose` text NOT NULL,
	`session_kind` text NOT NULL,
	`agent_type` text NOT NULL,
	`price_version` integer NOT NULL,
	`input` integer DEFAULT 0 NOT NULL,
	`output` integer DEFAULT 0 NOT NULL,
	`cache_read` integer DEFAULT 0 NOT NULL,
	`cache_write` integer DEFAULT 0 NOT NULL,
	`tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`agents_run` integer DEFAULT 0 NOT NULL,
	`agents_failed` integer DEFAULT 0 NOT NULL,
	`agent_ms` integer DEFAULT 0 NOT NULL,
	`agents_timed` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `account_id`, `model`, `purpose`, `session_kind`, `agent_type`, `price_version`)
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_run_agents` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`run_started_at` text NOT NULL,
	`task_id` text NOT NULL,
	`parent_id` text,
	`type` text,
	`description` text NOT NULL,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`error` text
);
--> statement-breakpoint
INSERT INTO `__new_run_agents`("id", "session_id", "run_started_at", "task_id", "parent_id", "type", "description", "status", "started_at", "finished_at", "error") SELECT "id", "session_id", "run_started_at", "task_id", "parent_id", "type", "description", "status", "started_at", "finished_at", NULL FROM `run_agents`;--> statement-breakpoint
DROP TABLE `run_agents`;--> statement-breakpoint
ALTER TABLE `__new_run_agents` RENAME TO `run_agents`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `run_agents_started_idx` ON `run_agents` (`started_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `run_agents_task` ON `run_agents` (`session_id`,`run_started_at`,`task_id`);--> statement-breakpoint
CREATE TABLE `__new_run_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`run_started_at` text NOT NULL,
	`agent_id` text,
	`tool` text NOT NULL,
	`summary` text NOT NULL,
	`phase` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`waited_ms` integer DEFAULT 0 NOT NULL,
	`ok` integer,
	`error` text
);
--> statement-breakpoint
INSERT INTO `__new_run_steps`("id", "session_id", "run_started_at", "agent_id", "tool", "summary", "phase", "started_at", "finished_at", "waited_ms", "ok", "error") SELECT "id", "session_id", "run_started_at", "agent_id", "tool", "summary", "phase", "started_at", "finished_at", "waited_ms", "ok", "error" FROM `run_steps`;--> statement-breakpoint
DROP TABLE `run_steps`;--> statement-breakpoint
ALTER TABLE `__new_run_steps` RENAME TO `run_steps`;--> statement-breakpoint
CREATE INDEX `run_steps_session_idx` ON `run_steps` (`session_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `run_steps_started_idx` ON `run_steps` (`started_at`);--> statement-breakpoint
CREATE INDEX `run_steps_tool_idx` ON `run_steps` (`tool`,`started_at`);--> statement-breakpoint
CREATE TABLE `__new_run_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`run_started_at` text NOT NULL,
	`finished_at` text NOT NULL,
	`account_id` text,
	`purpose` text,
	`cost_usd` real NOT NULL,
	`tokens` integer NOT NULL,
	`breakdown` text
);
--> statement-breakpoint
INSERT INTO `__new_run_usage`("id", "session_id", "run_started_at", "finished_at", "account_id", "purpose", "cost_usd", "tokens", "breakdown") SELECT "id", "session_id", "run_started_at", "finished_at", "account_id", "purpose", "cost_usd", "tokens", "breakdown" FROM `run_usage`;--> statement-breakpoint
DROP TABLE `run_usage`;--> statement-breakpoint
ALTER TABLE `__new_run_usage` RENAME TO `run_usage`;--> statement-breakpoint
CREATE INDEX `run_usage_finished_idx` ON `run_usage` (`finished_at`);--> statement-breakpoint
CREATE INDEX `run_usage_account_idx` ON `run_usage` (`account_id`,`finished_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `run_usage_run` ON `run_usage` (`session_id`,`run_started_at`);--> statement-breakpoint
-- The Usage history starts from the run detail still kept (90 days at most), priced at price version 1. A run still
-- going when the daemon stopped is left out: the next start ends it as interrupted and counts it then.
WITH `prices`(`prefix`, `per_input`, `per_output`, `per_cache_read`, `per_cache_write`) AS (
	VALUES ('claude-opus', 5, 25, 0.5, 6.25), ('claude-sonnet', 3, 15, 0.3, 3.75), ('claude-haiku', 1, 5, 0.1, 1.25), ('claude-fable', 15, 75, 1.5, 18.75)
),
`lines` AS (
	SELECT date(u.`finished_at`, 'localtime') AS `day`, coalesce(u.`account_id`, '') AS `account_id`,
		coalesce(json_extract(l.`value`, '$.model'), '') AS `model`, coalesce(u.`purpose`, '') AS `purpose`,
		coalesce(s.`kind`, 'unknown') AS `session_kind`,
		CASE WHEN json_extract(l.`value`, '$.agent_id') IS NULL THEN '' ELSE coalesce(json_extract(l.`value`, '$.agent_type'), '?') END AS `agent_type`,
		coalesce(json_extract(l.`value`, '$.input'), 0) AS `input`, coalesce(json_extract(l.`value`, '$.output'), 0) AS `output`,
		coalesce(json_extract(l.`value`, '$.cache_read'), 0) AS `cache_read`, coalesce(json_extract(l.`value`, '$.cache_write'), 0) AS `cache_write`
	FROM `run_usage` u JOIN json_each(u.`breakdown`) l LEFT JOIN `sessions` s ON s.`id` = u.`session_id`
	WHERE u.`breakdown` IS NOT NULL AND NOT EXISTS (SELECT 1 FROM `sessions` w WHERE w.`id` = u.`session_id` AND w.`run_started_at` = u.`run_started_at` AND w.`state` IN ('working', 'waiting_input', 'waiting_approval'))
)
INSERT INTO `usage_daily` (`day`, `account_id`, `model`, `purpose`, `session_kind`, `agent_type`, `price_version`, `input`, `output`, `cache_read`, `cache_write`, `tokens`, `cost_usd`)
SELECT `day`, `account_id`, `model`, `purpose`, `session_kind`, `agent_type`, 1, sum(`input`), sum(`output`), sum(`cache_read`), sum(`cache_write`),
	sum(`input` + `output` + `cache_read` + `cache_write`),
	sum((`input` * coalesce(`per_input`, 15) + `output` * coalesce(`per_output`, 75) + `cache_read` * coalesce(`per_cache_read`, 1.5) + `cache_write` * coalesce(`per_cache_write`, 18.75)) / 1000000.0)
FROM `lines` LEFT JOIN `prices` ON lower(`model`) LIKE `prefix` || '%'
WHERE true
GROUP BY `day`, `account_id`, `model`, `purpose`, `session_kind`, `agent_type`;--> statement-breakpoint
INSERT INTO `usage_daily` (`day`, `account_id`, `model`, `purpose`, `session_kind`, `agent_type`, `price_version`, `tokens`, `cost_usd`)
SELECT date(u.`finished_at`, 'localtime'), coalesce(u.`account_id`, ''), '', coalesce(u.`purpose`, ''), coalesce(s.`kind`, 'unknown'), '', 1, sum(u.`tokens`), sum(u.`cost_usd`)
FROM `run_usage` u LEFT JOIN `sessions` s ON s.`id` = u.`session_id`
WHERE u.`breakdown` IS NULL AND NOT EXISTS (SELECT 1 FROM `sessions` w WHERE w.`id` = u.`session_id` AND w.`run_started_at` = u.`run_started_at` AND w.`state` IN ('working', 'waiting_input', 'waiting_approval'))
GROUP BY 1, 2, 4, 5
ON CONFLICT DO UPDATE SET `tokens` = `tokens` + excluded.`tokens`, `cost_usd` = `cost_usd` + excluded.`cost_usd`;--> statement-breakpoint
-- Each run's main agent, the subagents it kept, and the ones only its usage lines name.
WITH `runs` AS (
	SELECT u.`session_id`, u.`run_started_at`, u.`breakdown`, date(u.`finished_at`, 'localtime') AS `day`, coalesce(u.`account_id`, '') AS `account_id`,
		coalesce(u.`purpose`, '') AS `purpose`, coalesce(s.`kind`, 'unknown') AS `session_kind`
	FROM `run_usage` u LEFT JOIN `sessions` s ON s.`id` = u.`session_id`
	WHERE NOT EXISTS (SELECT 1 FROM `sessions` w WHERE w.`id` = u.`session_id` AND w.`run_started_at` = u.`run_started_at` AND w.`state` IN ('working', 'waiting_input', 'waiting_approval'))
),
`agents` AS (
	SELECT `day`, `account_id`, `purpose`, `session_kind`, '' AS `agent_type`, 0 AS `failed`, 0 AS `ms`, 0 AS `timed` FROM `runs`
	UNION ALL
	SELECT r.`day`, r.`account_id`, r.`purpose`, r.`session_kind`, coalesce(a.`type`, '?'), a.`status` = 'failed',
		CASE WHEN a.`finished_at` IS NULL THEN 0 ELSE max(0, CAST(round((julianday(a.`finished_at`) - julianday(a.`started_at`)) * 86400000) AS INTEGER)) END,
		a.`finished_at` IS NOT NULL
	FROM `runs` r JOIN `run_agents` a ON a.`session_id` = r.`session_id` AND a.`run_started_at` = r.`run_started_at`
	UNION ALL
	SELECT r.`day`, r.`account_id`, r.`purpose`, r.`session_kind`, coalesce(max(json_extract(l.`value`, '$.agent_type')), '?'), 0, 0, 0
	FROM `runs` r JOIN json_each(r.`breakdown`) l
	WHERE json_extract(l.`value`, '$.agent_id') IS NOT NULL AND NOT EXISTS (
		SELECT 1 FROM `run_agents` a WHERE a.`session_id` = r.`session_id` AND a.`run_started_at` = r.`run_started_at` AND a.`task_id` = json_extract(l.`value`, '$.agent_id')
	)
	GROUP BY r.`session_id`, r.`run_started_at`, json_extract(l.`value`, '$.agent_id')
)
INSERT INTO `usage_daily` (`day`, `account_id`, `model`, `purpose`, `session_kind`, `agent_type`, `price_version`, `agents_run`, `agents_failed`, `agent_ms`, `agents_timed`)
SELECT `day`, `account_id`, '', `purpose`, `session_kind`, `agent_type`, 1, count(*), sum(`failed`), sum(`ms`), sum(`timed`)
FROM `agents`
WHERE true
GROUP BY `day`, `account_id`, `purpose`, `session_kind`, `agent_type`
ON CONFLICT DO UPDATE SET `agents_run` = `agents_run` + excluded.`agents_run`, `agents_failed` = `agents_failed` + excluded.`agents_failed`,
	`agent_ms` = `agent_ms` + excluded.`agent_ms`, `agents_timed` = `agents_timed` + excluded.`agents_timed`;--> statement-breakpoint
-- Runs kept before outcomes were recorded count under the outcome ''.
INSERT INTO `run_daily` (`day`, `account_id`, `purpose`, `session_kind`, `outcome`, `runs`, `subagents`)
SELECT date(u.`finished_at`, 'localtime'), coalesce(u.`account_id`, ''), coalesce(u.`purpose`, ''), coalesce(s.`kind`, 'unknown'), '', count(*),
	sum(
		(SELECT count(*) FROM `run_agents` a WHERE a.`session_id` = u.`session_id` AND a.`run_started_at` = u.`run_started_at`)
		+ (SELECT count(DISTINCT json_extract(l.`value`, '$.agent_id')) FROM json_each(u.`breakdown`) l
			WHERE json_extract(l.`value`, '$.agent_id') IS NOT NULL AND NOT EXISTS (
				SELECT 1 FROM `run_agents` a WHERE a.`session_id` = u.`session_id` AND a.`run_started_at` = u.`run_started_at` AND a.`task_id` = json_extract(l.`value`, '$.agent_id')
			))
	)
FROM `run_usage` u LEFT JOIN `sessions` s ON s.`id` = u.`session_id`
WHERE NOT EXISTS (SELECT 1 FROM `sessions` w WHERE w.`id` = u.`session_id` AND w.`run_started_at` = u.`run_started_at` AND w.`state` IN ('working', 'waiting_input', 'waiting_approval'))
GROUP BY 1, 2, 3, 4;
