-- NULL means historical request intent is unknown; never infer zero from the settled amount.
ALTER TABLE payments ADD COLUMN requested_amount integer CHECK (requested_amount IS NULL OR requested_amount >= 0);
