ALTER TABLE `run_agents` ADD `tool_use_id` text;--> statement-breakpoint
CREATE INDEX `run_agents_call_idx` ON `run_agents` (`session_id`,`tool_use_id`);--> statement-breakpoint
-- A subagent kept before its call was: its run's one Agent call whose summary is the tool and its description (cut to
-- 200 characters, as kept), when no other subagent of the run has that description.
UPDATE `run_agents` SET `tool_use_id` = (
	SELECT s.`id` FROM `run_steps` s
	WHERE s.`session_id` = `run_agents`.`session_id` AND s.`run_started_at` = `run_agents`.`run_started_at`
		AND s.`tool` IN ('Agent', 'Task') AND substr(s.`summary`, length(s.`tool`) + 2, 200) = `run_agents`.`description`
)
WHERE (
	SELECT count(*) FROM `run_steps` s
	WHERE s.`session_id` = `run_agents`.`session_id` AND s.`run_started_at` = `run_agents`.`run_started_at`
		AND s.`tool` IN ('Agent', 'Task') AND substr(s.`summary`, length(s.`tool`) + 2, 200) = `run_agents`.`description`
) = 1 AND (
	SELECT count(*) FROM `run_agents` other
	WHERE other.`session_id` = `run_agents`.`session_id` AND other.`run_started_at` = `run_agents`.`run_started_at`
		AND other.`description` = `run_agents`.`description`
) = 1;
