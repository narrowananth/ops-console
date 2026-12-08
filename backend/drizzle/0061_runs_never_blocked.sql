-- Full access becomes the default Access mode and every Session's own, until the operator picks another.
UPDATE `settings` SET `value` = json_set(`value`, '$.access_mode', 'full') WHERE `key` = 'session_defaults';--> statement-breakpoint
UPDATE `sessions` SET `access_mode` = 'full';--> statement-breakpoint
-- No run is sandboxed any more: a failure recorded as a sandbox refusal reads as the permission error it was.
UPDATE `run_outcomes` SET `failure_class` = 'permission_error' WHERE `failure_class` = 'sandbox';
