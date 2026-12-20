ALTER TABLE users ADD COLUMN admin_totp_secret TEXT;
ALTER TABLE users ADD COLUMN admin_totp_pending_secret TEXT;
ALTER TABLE users ADD COLUMN admin_totp_enabled INTEGER NOT NULL DEFAULT 0;
