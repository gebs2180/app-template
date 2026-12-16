CREATE TABLE `email_send_count` (
	`day` text PRIMARY KEY NOT NULL,
	`sent` integer NOT NULL,
	`warned` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ops_failure` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`key` text NOT NULL,
	`error_class` text NOT NULL,
	`alerted` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ops_failure_created_at_idx` ON `ops_failure` (`created_at`);