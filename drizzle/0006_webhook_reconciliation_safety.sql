CREATE TABLE `payment_webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text DEFAULT 'SEPAY' NOT NULL,
	`provider_request_id` text,
	`provider_transaction_id` text,
	`order_code` text,
	`payment_request_id` text,
	`invoice_id` text,
	`notification_type` text,
	`verification_status` text NOT NULL,
	`outcome` text NOT NULL,
	`reason` text,
	`http_status` integer NOT NULL,
	`received_amount` integer,
	`currency` text,
	`key_slot` text,
	`payload_sha256` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`payment_request_id`) REFERENCES `payment_requests`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "ck_webhook_events_verification" CHECK("verification_status" IN ('VERIFIED','REJECTED_AUTH','REJECTED_HMAC','REJECTED_TIMESTAMP','REJECTED_PAYLOAD','NOT_CONFIGURED')),
	CONSTRAINT "ck_webhook_events_outcome" CHECK("outcome" IN ('SETTLED','DEDUPLICATED','REVIEW','UNMATCHED','NON_PAID','OUT_OF_ORDER','REJECTED'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_webhook_events_provider_req` ON `payment_webhook_events` (`provider`,`provider_request_id`) WHERE "provider_request_id" IS NOT NULL AND "verification_status" = 'VERIFIED' AND "outcome" <> 'REJECTED';
--> statement-breakpoint
CREATE INDEX `idx_webhook_events_order_code` ON `payment_webhook_events` (`order_code`,`created_at`);
--> statement-breakpoint
CREATE INDEX `idx_webhook_events_tx` ON `payment_webhook_events` (`provider_transaction_id`) WHERE "provider_transaction_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_payments_external_ref_unique` ON `payments` (LOWER(TRIM(`reference`))) WHERE "method" IN ('BANK_TRANSFER','CARD','EWALLET') AND "reference" IS NOT NULL AND TRIM("reference") <> '';
