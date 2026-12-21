ALTER TABLE `sessions` ADD `side_chat_of` text REFERENCES sessions(id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `sessions_side_chat_idx` ON `sessions` (`side_chat_of`);
