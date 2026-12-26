-- Reserved on Phase 1 branch after origin/main cb70100; no other open PR at inspection.
CREATE TABLE payment_configuration_versions (
  version INTEGER PRIMARY KEY CHECK(version > 0),
  key_version TEXT NOT NULL,
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  qr_image_id TEXT REFERENCES image_assets(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
ALTER TABLE payment_requests ADD COLUMN configuration_version INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE payment_display_sessions (
  token_hash TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  expires_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  revoked_at INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX idx_payment_display_expiry ON payment_display_sessions(expires_at);
--> statement-breakpoint
CREATE TABLE image_assets (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK(purpose IN ('PRODUCT','BANK_QR')),
  product_id TEXT REFERENCES products(id),
  mime_type TEXT NOT NULL CHECK(mime_type IN ('image/png','image/jpeg','image/webp')),
  byte_length INTEGER NOT NULL CHECK(byte_length BETWEEN 1 AND 262144),
  width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 2048),
  height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 2048),
  storage TEXT NOT NULL CHECK(storage IN ('D1','R2')),
  object_key TEXT NOT NULL UNIQUE,
  content BLOB,
  thumbnail_content BLOB,
  thumbnail_mime_type TEXT CHECK(thumbnail_mime_type IN ('image/png','image/jpeg','image/webp')),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at TEXT,
  CHECK(thumbnail_content IS NULL OR length(thumbnail_content)<=65536),
  CHECK((storage='D1' AND content IS NOT NULL) OR (storage='R2' AND content IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_product_active_image ON image_assets(product_id) WHERE deleted_at IS NULL AND product_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE image_cleanup_queue (
  object_key TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
