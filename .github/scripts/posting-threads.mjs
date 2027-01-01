// Posting otomatis ke Threads akun @keepo_id (Threads API resmi Meta, tanpa pustaka tambahan).
// Masukan: .kepo-tmp/posting.json →
//   "threads": { "teks": "<posting, pola formula viral>", "balasan": "<balasan sendiri berisi link>", "topik": "<topik opsional>" }
//   "threads_balas": [{ "url": "https://www.threads.com/@org/post/KODE", "teks": "<balasan ke posting orang>" }]
// Rahasia: THREADS_TOKEN (token awal), THREADS_KUNCI (kunci sandi token perpanjangan). KERING=1 = hanya cek.
// Token perpanjangan disimpan TERSANDI di .kepo-token/threads.enc (dibawa antar-jalan lewat cache GitHub), jadi tidak perlu isi ulang tiap 60 hari.
// Rem: 1 posting per jalan; teks utama TANPA link; link hanya di balasan sendiri (App Store ?ct=threads-keepo).
// Balasan ke orang: maks 2 per jalan, posting ≤14 hari, tiap posting sekali, wajib "aku yang bikin" + link App Store ?ct=cari-threads.
// Balas komentar di posting sendiri: "node posting-threads.mjs ambil-komentar" menulis .kepo-tmp/komentar.json SEBELUM agen;
//   agen menulis "threads_komentar": [{ "id": "<id komentar>", "teks": "<balasan nyambung, gaya docs/hq/gaya-threads.md>" }].
//   Maks 5 per jalan, tanpa link, hanya id yang ada di komentar.json. Tidak ada template: tanpa tulisan agen = tidak dibalas.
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
  if (p.utas != null) {
    if (!Array.isArray(p.utas) || p.utas.length > 6) return 'utas maks 6 sambungan';
    for (const u of p.utas) if (typeof u !== 'string' || !u.trim() || u.length > 500 || /https?:\/\/|www\./i.test(u)) return 'sambungan utas tidak sah (kosong/>500/berisi link)';
  }
  if (p.balasan != null) {
    if (typeof p.balasan !== 'string' || p.balasan.length > 500) return 'balasan tidak sah';
    if (!/apps\.apple\.com\/id\/app\/id6835356338\?ct=threads-keepo/.test(p.balasan)) return 'balasan wajib link App Store ?ct=threads-keepo';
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
  if (!/apps\.apple\.com\/id\/app\/id6835356338\?ct=cari-threads/.test(b.teks)) return 'wajib link App Store ?ct=cari-threads';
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

if (process.argv[1]?.endsWith('posting-threads.mjs')) await (process.argv[2] === 'ambil-komentar' ? ambilKomentar() : utama());

async function siapToken() {
  const K = process.env.THREADS_KUNCI;
  if (K && existsSync(FILE_TOKEN)) { try { T = buka(readFileSync(FILE_TOKEN, 'utf8').trim(), K); } catch { catat('⚠️ Threads: token tersimpan tak bisa dibuka, pakai THREADS_TOKEN.'); } }
  if (!T) { catat('Threads: THREADS_TOKEN belum diisi, dilewati.'); return false; }
  try {
    const me = await api('/me', { fields: 'username' });
    if (me.username !== AKUN) { catat(`❌ Threads: token milik @${me.username}, bukan @${AKUN}. Tidak memposting.`); return false; }
  } catch (err) { catat(`❌ Threads: token ditolak (${err.message}).`); return false; }
  return true;
}

// Komentar orang di 10 posting terakhir yang belum dibalas → .kepo-tmp/komentar.json (bahan agen).
export async function ambilKomentar() {
  mkdirSync('.kepo-tmp', { recursive: true });
  const hasil = [];
  try {
    if (!(await siapToken())) return;
    const { data: posts = [] } = await api('/me/threads', { fields: 'id,text,is_reply', limit: 25 });
    writeFileSync('.kepo-tmp/threads-lalu.json', JSON.stringify(posts.filter((x) => !x.is_reply && x.text).slice(0, 10).map((x) => x.text), null, 1));
    for (const p of posts) {
      const { data: conv = [] } = await api(`/${p.id}/conversation`, { fields: 'id,text,username,replied_to', reverse: false });
      const sudah = new Set(conv.filter((c) => c.username === AKUN).map((c) => c.replied_to?.id));
      for (const c of conv) if (c.username !== AKUN && !sudah.has(c.id)) hasil.push({ id: c.id, dari: c.username, komentar: c.text || '', posting_kita: (conv.find((x) => x.id === c.replied_to?.id)?.text || p.text || '').slice(0, 300) });
    }
  } catch (err) { catat(`⚠️ Threads: ambil komentar gagal (${err.message}).`); }
  writeFileSync('.kepo-tmp/komentar.json', JSON.stringify(hasil, null, 1));
  console.log(`Threads: ${hasil.length} komentar belum dibalas.`);
}
// Kemiripan kata (0-1) untuk menolak posting kembar.
export function mirip(a, b) {
  const k = (t) => new Set(String(t).toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]{3,}/gu) || []);
  const A = k(a), B = k(b); if (!A.size || !B.size) return 0;
  let sama = 0; for (const w of A) if (B.has(w)) sama++;
  return sama / Math.min(A.size, B.size);
}
export function sahKomentar(b, ids) {
  if (!b || !ids.has(String(b.id))) return 'id tidak ada di komentar.json';
  if (typeof b.teks !== 'string' || !b.teks.trim() || b.teks.length > 300) return 'teks tidak sah';
  if (/https?:\/\/|www\./i.test(b.teks)) return 'tanpa link';
  return null;
}

async function utama() {
  let semua = {};
  try { semua = JSON.parse(readFileSync(FILE, 'utf8')); } catch { }
  const rencana = semua.threads || {};
  const balasOrang = (Array.isArray(semua.threads_balas) ? semua.threads_balas : []).map((b) => ({ ...b, salah: sahBalasOrang(b) }));
  const e = sah(rencana);
  if (KERING) { console.log('KERING posting:', e || 'lolos'); balasOrang.forEach((b) => console.log('KERING balas', b.url, '→', b.salah || 'lolos')); return; }
  mkdirSync('.kepo-tmp', { recursive: true });

  const K = process.env.THREADS_KUNCI;
  if (!(await siapToken())) return;

  // Perpanjang token & simpan tersandi (dibawa ke jalan berikutnya lewat cache).
  try {
    const rf = await fetch(`https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(T)}`).then((r) => r.json());
    const hari = Math.round((rf.expires_in || 0) / 86400);
    if (rf.access_token && K) { mkdirSync('.kepo-token', { recursive: true }); writeFileSync(FILE_TOKEN, sandi(rf.access_token, K)); console.log(`Threads: token diperpanjang ${hari} hari, disimpan tersandi.`); }
    else if (rf.access_token) catat('⚠️ Threads: THREADS_KUNCI belum ada, token perpanjangan tidak tersimpan.');
    else catat(`⚠️ Threads: perpanjang token gagal (${rf.error?.message || 'tanpa token'}).`);
  } catch { }

  // 1) Posting sendiri
  let lalu = [];
  try { lalu = JSON.parse(readFileSync('.kepo-tmp/threads-lalu.json', 'utf8')); } catch { }
  const kembar = !e && lalu.find((t) => mirip(rencana.teks, t) >= 0.5);
  if (e) catat(`Threads: posting dilewati (${e}).`);
  else if (kembar) catat(`Threads: posting dilewati (mirip posting lama: "${kembar.slice(0, 50)}…").`);
  else {
    try {
      const id = await terbit(rencana.teks, null, (rencana.topik || '').replace(/[.&]/g, '').slice(0, 50) || null);
      const { permalink } = await api(`/${id}`, { fields: 'permalink' });
      catat(`✅ Threads @${AKUN}: ${permalink || id}`);
      let ujung = id;
      for (const u of rencana.utas || []) { await jeda(2000); ujung = await terbit(u.trim(), ujung); }
      if (rencana.utas?.length) catat(`✅ Threads: utas ${rencana.utas.length + 1} bagian`);
      if (rencana.balasan) { await jeda(2000); await terbit(rencana.balasan, ujung); catat('✅ Threads: link ditaruh di balasan sendiri'); }
    } catch (err) { catat(`❌ Threads posting gagal: ${err.message}`); }
  }

  // 2) Balas komentar orang di posting sendiri (teks ditulis agen, nyambung ke isi komentar).
  let ids = new Set();
  try { ids = new Set(JSON.parse(readFileSync('.kepo-tmp/komentar.json', 'utf8')).map((c) => String(c.id))); } catch { }
  let nk = 0;
  for (const b of (Array.isArray(semua.threads_komentar) ? semua.threads_komentar : [])) {
    if (nk >= MAKS_BALAS_KOMENTAR) break;
    const salah = sahKomentar(b, ids);
    if (salah) { catat(`Threads: balas komentar ${b?.id} dilewati (${salah}).`); continue; }
    try { await terbit(b.teks.trim(), String(b.id)); nk++; ids.delete(String(b.id)); catat(`✅ Threads: balas komentar: "${b.teks.trim().slice(0, 60)}"`); await jeda(4000); }
    catch (err) { catat(`❌ Threads: balas komentar gagal (${err.message}).`); }
  }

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
