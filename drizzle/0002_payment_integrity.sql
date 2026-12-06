ALTER TABLE `payments` ADD `idempotency_key` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_payments_idempotency_key` ON `payments` (`idempotency_key`) WHERE `idempotency_key` IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER `trg_payments_method_insert`
BEFORE INSERT ON `payments`
FOR EACH ROW
WHEN NEW.`method` NOT IN ('CASH', 'BANK_TRANSFER', 'CARD', 'EWALLET')
BEGIN
  SELECT RAISE(ABORT, 'INVALID_PAYMENT_METHOD');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_payments_method_update`
BEFORE UPDATE OF `method` ON `payments`
FOR EACH ROW
WHEN NEW.`method` NOT IN ('CASH', 'BANK_TRANSFER', 'CARD', 'EWALLET')
BEGIN
  SELECT RAISE(ABORT, 'INVALID_PAYMENT_METHOD');
END;
