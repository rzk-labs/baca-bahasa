// Posting otomatis ke Threads akun @keepo_id (Threads API resmi Meta, tanpa pustaka tambahan).
// Masukan: .kepo-tmp/posting.json →
//   "threads": { "teks": "<posting, pola formula viral>", "balasan": "<balasan sendiri berisi link>", "topik": "<topik opsional>" }
//   "threads_balas": [{ "url": "https://www.threads.com/@org/post/KODE", "teks": "<balasan ke posting orang>" }]
// Rahasia: THREADS_TOKEN (token awal), THREADS_KUNCI (kunci sandi token perpanjangan). KERING=1 = hanya cek.
// Token perpanjangan disimpan TERSANDI di .kepo-token/threads.enc (dibawa antar-jalan lewat cache GitHub), jadi tidak perlu isi ulang tiap 60 hari.
// Rem: 1 posting per jalan; teks utama TANPA link; link hanya di balasan sendiri (?ref=threads-keepo).
// Balasan ke orang: maks 2 per jalan, posting ≤14 hari, tiap posting sekali, wajib "aku yang bikin" + ?ref=cari-threads.
// Balas komentar di posting sendiri: maks 5 per jalan (memancing percakapan = jangkauan naik), tanpa link.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const API = 'https://graph.threads.net/v1.0';
const AKUN = 'keepo_id';
const MAKS_BALAS_ORANG = 2, MAKS_BALAS_KOMENTAR = 5, BATAS_HARI = 14;
const KERING = process.env.KERING === '1';
const FILE = process.env.POSTING_JSON || '.kepo-tmp/posting.json';
const FILE_TOKEN = '.kepo-token/threads.enc';
const catat = (s) => { console.log(s); if (!KERING) appendFileSync('.kepo-tmp/posting-log.md', s + '\n'); };

// ---------- token tersandi ----------
const kunci = (k) => createHash('sha256').update(k).digest();
export function sandi(teks, k) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', kunci(k), iv);
  const isi = Buffer.concat([c.update(teks, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), isi]).toString('base64');
}
export function buka(b64, k) {
  const b = Buffer.from(b64, 'base64'), d = createDecipheriv('aes-256-gcm', kunci(k), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// ---------- pemeriksaan isi ----------
export function sah(p) {
  if (!p || typeof p.teks !== 'string' || !p.teks.trim()) return 'teks kosong';
  if (p.teks.length > 500) return `teks ${p.teks.length} huruf (maks 500)`;
  if (/https?:\/\/|www\./i.test(p.teks)) return 'teks utama tidak boleh berisi link (taruh di balasan)';
  if (p.balasan != null) {
    if (typeof p.balasan !== 'string' || p.balasan.length > 500) return 'balasan tidak sah';
    if (!/\?ref=threads-keepo/.test(p.balasan)) return 'balasan wajib link ?ref=threads-keepo';
  }
  return null;
}
const ABJAD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export function idDariUrl(url) {
  const m = /threads\.(?:com|net)\/@([\w.]+)\/post\/([A-Za-z0-9_-]{8,})/.exec(url || '');
  if (!m) return null;
  let id = 0n;
  for (const ch of m[2].slice(0, 11)) id = id * 64n + BigInt(ABJAD.indexOf(ch));
  const hari = (Date.now() - (Number(id >> 23n) + 1314220021721)) / 864e5;
  return { org: m[1].toLowerCase(), kode: m[2], id: id.toString(), hari };
}
export function sahBalasOrang(b) {
  const u = idDariUrl(b?.url);
  if (!u) return 'url Threads tidak sah';
  if (u.org === AKUN) return 'posting sendiri';
  if (!(u.hari >= 0 && u.hari <= BATAS_HARI)) return `posting ${Math.round(u.hari)} hari (maks ${BATAS_HARI})`;
  if (typeof b.teks !== 'string' || !b.teks.trim() || b.teks.length > 500) return 'teks tidak sah';
  if (!/aku yang bikin/i.test(b.teks)) return 'wajib jujur "aku yang bikin"';
  if (!/\?ref=cari-threads/.test(b.teks)) return 'wajib link ?ref=cari-threads';
  return null;
}

// ---------- API ----------
let T = process.env.THREADS_TOKEN;
async function api(path, params = {}, method = 'GET') {
  const q = new URLSearchParams({ ...params, access_token: T });
  const r = await fetch(`${API}${path}?${q}`, { method });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error?.message || `HTTP ${r.status}`);
  return j;
}
const jeda = (ms) => new Promise((r) => setTimeout(r, ms));
async function terbit(teks, balasKe, topik) {
  const c = await api('/me/threads', { media_type: 'TEXT', text: teks, ...(balasKe ? { reply_to_id: balasKe } : {}), ...(topik ? { topic_tag: topik } : {}) }, 'POST');
  await jeda(3000);
  return (await api('/me/threads_publish', { creation_id: c.id }, 'POST')).id;
}

if (process.argv[1]?.endsWith('posting-threads.mjs')) await utama();

async function utama() {
  let semua = {};
  try { semua = JSON.parse(readFileSync(FILE, 'utf8')); } catch { }
  const rencana = semua.threads || {};
  const balasOrang = (Array.isArray(semua.threads_balas) ? semua.threads_balas : []).map((b) => ({ ...b, salah: sahBalasOrang(b) }));
  const e = sah(rencana);
  if (KERING) { console.log('KERING posting:', e || 'lolos'); balasOrang.forEach((b) => console.log('KERING balas', b.url, '→', b.salah || 'lolos')); return; }
  mkdirSync('.kepo-tmp', { recursive: true });

  // Pakai token perpanjangan tersandi bila ada (lebih baru dari THREADS_TOKEN).
  const K = process.env.THREADS_KUNCI;
  if (K && existsSync(FILE_TOKEN)) { try { T = buka(readFileSync(FILE_TOKEN, 'utf8').trim(), K); } catch { catat('⚠️ Threads: token tersimpan tak bisa dibuka, pakai THREADS_TOKEN.'); } }
  if (!T) { catat('Threads: THREADS_TOKEN belum diisi, dilewati.'); return; }

  try {
    const me = await api('/me', { fields: 'username' });
    if (me.username !== AKUN) { catat(`❌ Threads: token milik @${me.username}, bukan @${AKUN}. Tidak memposting.`); return; }
  } catch (err) { catat(`❌ Threads: token ditolak (${err.message}).`); return; }

  // Perpanjang token & simpan tersandi (dibawa ke jalan berikutnya lewat cache).
  try {
    const rf = await fetch(`https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(T)}`).then((r) => r.json());
    const hari = Math.round((rf.expires_in || 0) / 86400);
    if (rf.access_token && K) { mkdirSync('.kepo-token', { recursive: true }); writeFileSync(FILE_TOKEN, sandi(rf.access_token, K)); console.log(`Threads: token diperpanjang ${hari} hari, disimpan tersandi.`); }
    else if (rf.access_token) catat('⚠️ Threads: THREADS_KUNCI belum ada, token perpanjangan tidak tersimpan.');
    else catat(`⚠️ Threads: perpanjang token gagal (${rf.error?.message || 'tanpa token'}).`);
  } catch { }

  // 1) Posting sendiri
  if (e) catat(`Threads: posting dilewati (${e}).`);
  else {
    try {
      const id = await terbit(rencana.teks, null, (rencana.topik || '').replace(/[.&]/g, '').slice(0, 50) || null);
      const { permalink } = await api(`/${id}`, { fields: 'permalink' });
      catat(`✅ Threads @${AKUN}: ${permalink || id}`);
      if (rencana.balasan) { await jeda(2000); await terbit(rencana.balasan, id); catat('✅ Threads: link ditaruh di balasan sendiri'); }
    } catch (err) { catat(`❌ Threads posting gagal: ${err.message}`); }
  }

  // 2) Balas komentar orang di posting sendiri (ucapan terima kasih/lanjutkan obrolan, tanpa link).
  try {
    let n = 0;
    const { data: posts = [] } = await api('/me/threads', { fields: 'id,timestamp', limit: 10 });
    for (const p of posts) {
      if (n >= MAKS_BALAS_KOMENTAR) break;
      const { data: conv = [] } = await api(`/${p.id}/conversation`, { fields: 'id,text,username,replied_to,is_reply_owned_by_me', reverse: false });
      const sudah = new Set(conv.filter((c) => c.username === AKUN).map((c) => c.replied_to?.id));
      for (const c of conv) {
        if (n >= MAKS_BALAS_KOMENTAR) break;
        if (c.username === AKUN || sudah.has(c.id) || c.replied_to?.id !== p.id) continue;
        const teks = balasKomentar(c.text || '');
        await terbit(teks, c.id); n++;
        catat(`✅ Threads: balas komentar @${c.username}`);
        await jeda(4000);
      }
    }
    if (!n) console.log('Threads: tidak ada komentar baru.');
  } catch (err) { catat(`⚠️ Threads: cek komentar gagal (${err.message}).`); }

  // 3) Balas posting orang (calon pengguna yang bertanya).
  let n = 0;
  for (const b of balasOrang) {
    if (n >= MAKS_BALAS_ORANG) break;
    if (b.salah) { catat(`Threads: balas ${b.url} dilewati (${b.salah}).`); continue; }
    const u = idDariUrl(b.url);
    try {
      await terbit(b.teks, u.id); n++;
      catat(`✅ Threads: membalas @${u.org} ${b.url}`);
      await jeda(5000);
    } catch (err) { catat(`❌ Threads: balas @${u.org} gagal (${err.message}).`); }
  }
}

// Balasan komentar sederhana & variatif (tanpa link): terima kasih + pertanyaan balik supaya obrolan jalan.
export function balasKomentar(teks) {
  const t = teks.toLowerCase();
  const tanya = /\?|gimana|apa|mana|berapa|bisa/.test(t);
  const pilihan = tanya
    ? ['Pertanyaan bagus! Info lengkapnya ada di balasan pertamaku ya 🙏', 'Bisa banget. Kamu lagi belajar bahasa apa sekarang?']
    : ['Makasih udah mampir! Kamu lagi belajar bahasa apa nih?', 'Setuju 😆 Kalau kamu, biasanya belajar dari apa?', 'Relate banget. Udah berapa lama belajar bahasanya?'];
  return pilihan[teks.length % pilihan.length];
}
