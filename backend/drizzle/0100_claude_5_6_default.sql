-- The defaults still on the seeded Sonnet 5.5 follow the `sonnet` alias to Sonnet 5.6.
UPDATE `settings` SET `value` = json_set(`value`, '$.model', 'claude-sonnet-5-6') WHERE `key` = 'session_defaults' AND json_extract(`value`, '$.model') = 'claude-sonnet-5-5';
