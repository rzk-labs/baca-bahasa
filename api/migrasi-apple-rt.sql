-- Simpan refresh token Apple agar bisa dicabut saat akun dihapus (App Store 5.1.1(v)).
ALTER TABLE users ADD COLUMN apple_rt TEXT;
