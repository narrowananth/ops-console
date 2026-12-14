DELETE FROM `health_checks` WHERE `target` = 'connector' AND `target_id` = 'microsoft_365';--> statement-breakpoint
DELETE FROM `connectors` WHERE `id` = 'microsoft_365';--> statement-breakpoint
INSERT INTO `connectors` (`id`, `status`, `config`) VALUES ('outlook', 'off', '{}') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO `connectors` (`id`, `status`, `config`) VALUES ('teams', 'off', '{}') ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE `connectors` SET `status` = 'off', `config` = '{}', `status_detail` = NULL, `account_label` = NULL, `login` = NULL WHERE `id` = 'gmail';
