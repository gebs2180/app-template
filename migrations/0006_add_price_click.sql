CREATE TABLE `price_click` (
	`day` text NOT NULL,
	`plan` text NOT NULL,
	`monthly_cents` integer NOT NULL,
	`clicks` integer NOT NULL,
	PRIMARY KEY(`day`, `plan`, `monthly_cents`)
);
--> statement-breakpoint
CREATE TABLE `price_click_visitor` (
	`key` text PRIMARY KEY NOT NULL,
	`day` text NOT NULL
);
