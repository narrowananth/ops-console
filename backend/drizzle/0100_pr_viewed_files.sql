CREATE TABLE `pr_viewed_files` (
	`repo_id` text NOT NULL,
	`pr_number` integer NOT NULL,
	`path` text NOT NULL,
	`viewed_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`repo_id`, `pr_number`, `path`),
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
