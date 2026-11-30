-- Login Apple & Google: kolom sub (ID tetap dari penyedia). Jalankan sekali: npx wrangler d1 execute kepo-db --remote --file=migrasi-sso.sql
ALTER TABLE users ADD COLUMN apple_sub TEXT;
ALTER TABLE users ADD COLUMN google_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_apple ON users(apple_sub) WHERE apple_sub IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google ON users(google_sub) WHERE google_sub IS NOT NULL;
