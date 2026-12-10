CREATE TABLE `payment_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`invoice_id` text NOT NULL,
	`provider` text DEFAULT 'SEPAY' NOT NULL,
	`channel` text DEFAULT 'AUTO_VERIFIED' NOT NULL,
	`order_code` text NOT NULL,
	`expected_amount` integer NOT NULL,
	`currency` text DEFAULT 'VND' NOT NULL,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`idempotency_key` text NOT NULL,
	`provider_order_id` text,
	`provider_transaction_id` text,
	`checkout_url` text,
	`qr_data` text,
	`metadata_json` text,
	`mismatch_reason` text,
	`created_by` text NOT NULL,
	`expires_at` text NOT NULL,
	`paid_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "ck_payment_requests_amount" CHECK("expected_amount" > 0),
	CONSTRAINT "ck_payment_requests_status" CHECK("status" IN ('PENDING','PAID','EXPIRED','FAILED','CANCELLED','REVIEW'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payment_requests_order_code_unique` ON `payment_requests` (`order_code`);
--> statement-breakpoint
CREATE UNIQUE INDEX `payment_requests_idempotency_key_unique` ON `payment_requests` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX `idx_payment_requests_invoice_status` ON `payment_requests` (`invoice_id`,`status`);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_payment_requests_provider_tx` ON `payment_requests` (`provider_transaction_id`) WHERE "provider_transaction_id" IS NOT NULL;
