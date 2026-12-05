CREATE TABLE `login_rate_limits` (
	`scope_key` text PRIMARY KEY NOT NULL,
	`window_started_at` integer NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_login_rate_limits_window` ON `login_rate_limits` (`window_started_at`);
