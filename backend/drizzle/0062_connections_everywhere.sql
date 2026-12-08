-- Every Session reaches every Connection with access: no Session keeps a scope.
DROP TABLE `session_connections`;--> statement-breakpoint
-- No Connection or Kubernetes context carries an Environment or a PROD mark.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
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
	`alert_id` text,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`alert_id`) REFERENCES `alerts`(`id`) ON UPDATE no action ON DELETE set null
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_action_log`("id", "at", "actor", "kind", "session_id", "target", "command", "outcome", "error_message", "finished_at", "connection_id", "alert_id") SELECT "id", "at", "actor", "kind", "session_id", "target", "command", "outcome", "error_message", "finished_at", "connection_id", "alert_id" FROM `action_log`;--> statement-breakpoint
DROP TABLE `action_log`;--> statement-breakpoint
ALTER TABLE `__new_action_log` RENAME TO `action_log`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `action_log_at_idx` ON `action_log` ("at" DESC);--> statement-breakpoint
CREATE INDEX `action_log_session_idx` ON `action_log` (`session_id`,`at`);--> statement-breakpoint
CREATE INDEX `action_log_connection_idx` ON `action_log` (`connection_id`);--> statement-breakpoint
CREATE INDEX `action_log_alert_idx` ON `action_log` (`alert_id`);--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `env`;--> statement-breakpoint
DELETE FROM `settings` WHERE `key` = 'prod_kube_contexts';
