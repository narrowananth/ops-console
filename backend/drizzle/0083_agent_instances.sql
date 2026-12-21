CREATE TABLE `account_models` (
	`account_id` text NOT NULL,
	`model` text NOT NULL,
	`name` text,
	`efforts` text,
	`position` integer NOT NULL,
	PRIMARY KEY(`account_id`, `model`),
	FOREIGN KEY (`account_id`) REFERENCES `claude_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_models_model_idx` ON `account_models` (`model`);--> statement-breakpoint
CREATE TABLE `account_variables` (
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`value` text,
	`secret` integer DEFAULT false NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`account_id`, `name`),
	FOREIGN KEY (`account_id`) REFERENCES `claude_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "account_variables_secret_bool" CHECK("account_variables"."secret" IN (0, 1)),
	CONSTRAINT "account_variables_secret_value" CHECK(("account_variables"."secret" = 1 AND "account_variables"."value" IS NULL) OR ("account_variables"."secret" = 0 AND "account_variables"."value" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE `claude_accounts` ADD `program` text;--> statement-breakpoint
ALTER TABLE `claude_accounts` ADD `check_timeout_s` integer CONSTRAINT "claude_accounts_check_timeout" CHECK("check_timeout_s" IS NULL OR "check_timeout_s" BETWEEN 5 AND 300);
