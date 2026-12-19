CREATE TABLE `user_activity` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`active_days` integer NOT NULL,
	`last_active_day` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_activity_user_id_unique` ON `user_activity` (`user_id`);--> statement-breakpoint
CREATE INDEX `user_activity_last_active_day_idx` ON `user_activity` (`last_active_day`);