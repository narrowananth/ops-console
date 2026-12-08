DROP TABLE `trigger_helper_skills`;--> statement-breakpoint
DROP TABLE `trigger_settings`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_fixes` (
	`id` text PRIMARY KEY NOT NULL,
	`review_id` text NOT NULL,
	`session_id` text,
	`stage` text DEFAULT 'branch' NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`branch` text,
	`pr_number` integer,
	`pr_url` text,
	`error_message` text,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`finished_at` text,
	`skill` text,
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "fixes_skill_json" CHECK("__new_fixes"."skill" IS NULL OR json_valid("__new_fixes"."skill"))
);
--> statement-breakpoint
INSERT INTO `__new_fixes`("id", "review_id", "session_id", "stage", "status", "branch", "pr_number", "pr_url", "error_message", "started_at", "finished_at", "skill") SELECT "id", "review_id", "session_id", "stage", "status", "branch", "pr_number", "pr_url", "error_message", "started_at", "finished_at", "skill" FROM `fixes`;--> statement-breakpoint
DROP TABLE `fixes`;--> statement-breakpoint
ALTER TABLE `__new_fixes` RENAME TO `fixes`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `fixes_review_id_unique` ON `fixes` (`review_id`);--> statement-breakpoint
CREATE INDEX `fixes_session_idx` ON `fixes` (`session_id`);--> statement-breakpoint
ALTER TABLE `reports` DROP COLUMN `branches`;--> statement-breakpoint
-- A Fix makes no Jira ticket: one that stopped at the Ticket stage resumes at Branch.
UPDATE `fixes` SET `stage` = 'branch' WHERE `stage` = 'ticket';--> statement-breakpoint
-- Only the site stays in the Jira config: the rest served the Fix's Jira ticket.
UPDATE `connectors`
SET `config` = json_remove(`config`, '$.project_key', '$.issue_types', '$.in_review_status', '$.create_tickets')
WHERE `id` = 'jira';
