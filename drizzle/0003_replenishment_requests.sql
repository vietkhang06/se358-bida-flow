CREATE TABLE `replenishment_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`product_id` text NOT NULL,
	`requested_qty` real NOT NULL,
	`received_qty` real DEFAULT 0 NOT NULL,
	`unit_cost` real DEFAULT 0 NOT NULL,
	`supplier_name` text,
	`note` text,
	`status` text DEFAULT 'REQUESTED' NOT NULL,
	`requested_by` text NOT NULL,
	`approved_by` text,
	`received_by` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`received_at` text,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`received_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "ck_replenishment_requested_qty" CHECK("replenishment_requests"."requested_qty" > 0),
	CONSTRAINT "ck_replenishment_received_qty" CHECK("replenishment_requests"."received_qty" >= 0),
	CONSTRAINT "ck_replenishment_unit_cost" CHECK("replenishment_requests"."unit_cost" >= 0),
	CONSTRAINT "ck_replenishment_status" CHECK("replenishment_requests"."status" IN ('REQUESTED','APPROVED','RECEIVED','CANCELLED'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `replenishment_requests_code_unique` ON `replenishment_requests` (`code`);