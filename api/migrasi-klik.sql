-- Klik link pintar /unduh?s=<sumber> (anonim, tanpa IP): per hari, sumber, jenis HP.
CREATE TABLE IF NOT EXISTS klik (day TEXT NOT NULL, src TEXT NOT NULL, os TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, src, os));
