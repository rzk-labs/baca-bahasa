# Tugas Rizka (hanya bisa founder)

**Inti:** hanya login, data diri, dan uang. Sisanya dikerjakan Claude + tim agent.
Selesai satu → bilang ke Claude "tugas N beres". Jangan kirim kode/password di chat.

## 1. Kunci Meta untuk Threads ⭐ paling penting (±15 menit)
- developers.facebook.com → **My Apps → Create App** → pilih use case **"Access the Threads API"**.
- Use cases → Threads API → **Customize**: centang `threads_basic`, `threads_content_publish`, `threads_manage_replies`.
- App roles → Roles → **Add Threads Tester** → `keepo_id`. Terima undangan di app Threads (Pengaturan → Akun → Izin situs web).
- Kembali ke Use cases → Threads API → Settings → **User Token Generator → Generate** (login sebagai @keepo_id, bukan akun pribadi).
- Salin token → github.com/rzk-labs/baca-bahasa/settings/secrets/actions/new → Name `THREADS_TOKEN`.
- Skrip menolak memposting bila token bukan milik @keepo_id. Token berlaku 60 hari; agen memberi tanda di #2164 bila hampir habis.

## 2. Akun penerima pembayaran Midtrans (±20 menit + verifikasi beberapa hari)
- Daftar di midtrans.com sebagai **perorangan** (KTP + rekening bank).
- Setelah aktif: isi Server Key ke GitHub Secret `MIDTRANS_SERVER_KEY`.
- Membuka: Premium lewat QRIS/GoPay di versi web.

## 3. Apple: perjanjian jualan + v1.1 (±15 menit)
- App Store Connect → Business → tanda tangani **Paid Apps Agreement**, isi bank & pajak.
- Daftar **App Store Small Business Program** (potongan 15%, bukan 30%).
- Membuka: langganan Premium di iPhone + kirim v1.1 ke App Review.

## 4. Akun TikTok (belum ada akun; ±5 menit, opsional)
- Daftar pakai email Keepo; foto profil `keepo-ios/icon-src.png`.
- Membuka: video cerita otomatis di TikTok.

## 5. Keputusan (cukup balas ya/tidak)
- Model Premium: **gratis 1 buku/7 hari, lalu Premium** (pemenang iterasi).
- Program guru: agen menyiapkan pesan ke 20 guru, kamu setujui sekali per batch.
- Iklan: **tidak dulu** (model: peluang rugi 65–82%).
- Premium buka akhir Februari walau aturan fase 2 belum terpenuhi.

## 6. Domain keepo.id (±15 menit, ±Rp190–250 rb/tahun) — ditambah 2 Jan 2027
- Cek 2 Jan: **keepo.id belum terdaftar** (RDAP PANDI 404). keepo.app sudah milik orang.
- Beli di registrar resmi PANDI (mis. Hostinger Rp189.900 tahun pertama, perpanjang ±Rp252.900). .id biasa tidak butuh dokumen khusus (aturan bisa beda per registrar).
- Setelah beli: ganti nameserver ke Cloudflare (gratis) → Claude pasang:
  - `keepo.id` = web app; `keepo.id/unduh?s=<sumber>` = hitung klik lalu arahkan iPhone → App Store, Android → Play Store/web.
- Membuka: link rapi di Threads/DM, angka klik per sumber kembali terlihat di /hitung.

## 7. Google Play Console (±30 menit + 14 hari uji)
- Daftar akun developer **perorangan** US$25 (sekali bayar) + verifikasi identitas.
- ⚠️ Aturan akun perorangan baru: **uji tertutup minimal 12 penguji selama 14 hari berturut-turut** sebelum boleh terbit. Penguji dicari lewat kampanye publik "12 Orang Pertama Keepo Android" (Threads/Bluesky + form di /unduh). **Jangan libatkan tim kerja (Stalk/MACACA)**: Keepo terpisah dari bisnis lain.
- Keputusan 2 Jan 2027: hadiah penguji = **Premium gratis 1 tahun**; kampanye baru mulai **setelah akun Play Console jadi**. Form Gmail: simpan email saja, hapus 30 hari setelah rilis, sebut di privasi.html.
- Claude bikin versi Android (pembungkus web resmi Google, Bubblewrap/TWA) dan unggah lewat GitHub Actions.
