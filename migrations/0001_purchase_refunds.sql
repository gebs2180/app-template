CREATE TABLE `payment_revocation` (
	`payment_intent_id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`stripe_event_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `purchase` ADD `payment_intent_id` text;--> statement-breakpoint
CREATE INDEX `purchase_payment_intent_id_idx` ON `purchase` (`payment_intent_id`);