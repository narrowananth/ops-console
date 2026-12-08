DROP TABLE `job_steps`;--> statement-breakpoint
ALTER TABLE `fixes` DROP COLUMN `playbook_name`;--> statement-breakpoint
ALTER TABLE `fixes` DROP COLUMN `playbook_rules`;--> statement-breakpoint
ALTER TABLE `fixes` DROP COLUMN `playbook_skills`;--> statement-breakpoint
ALTER TABLE `reports` DROP COLUMN `playbook_name`;--> statement-breakpoint
ALTER TABLE `reports` DROP COLUMN `playbook_rules`;--> statement-breakpoint
ALTER TABLE `reports` DROP COLUMN `playbook_skills`;--> statement-breakpoint
-- The Playbook upgrade notice and the Playbooks' held Skills are gone with the Playbook code.
DELETE FROM `settings` WHERE `key` IN ('triggers.migration_notice', 'triggers.playbook_skills');
