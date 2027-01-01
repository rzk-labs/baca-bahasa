// Posting otomatis ke Threads akun @keepo_id (Threads API resmi Meta, tanpa pustaka tambahan).
// Masukan: .kepo-tmp/posting.json → "threads": { "teks": "<posting, pola Buku Formula T-x>", "balasan": "<balasan sendiri berisi link>" }
// Rahasia: THREADS_TOKEN (token jangka panjang). Kosong = lewati (aman). KERING=1 = hanya cek, tidak memposting.
// Rem: 1 posting per jalan (agen jalan 3x sehari), teks utama maks 500 huruf TANPA link,
// link hanya di balasan sendiri (formula T-3) dan wajib ?ref=threads-keepo. Akun WAJIB @keepo_id.
import { readFileSync, appendFileSync } from 'node:fs';

const API = 'https://graph.threads.net/v1.0';
const AKUN = 'keepo_id';
const KERING = process.env.KERING === '1';
const T = process.env.THREADS_TOKEN;
const FILE = process.env.POSTING_JSON || '.kepo-tmp/posting.json';
const catat = (s) => { console.log(s); if (!KERING) appendFileSync('.kepo-tmp/posting-log.md', s + '\n'); };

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

async function api(path, params = {}, method = 'GET') {
  const q = new URLSearchParams({ ...params, access_token: T });
  const r = await fetch(`${API}${path}?${q}`, { method });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error?.message || `HTTP ${r.status}`);
  return j;
}
const jeda = (ms) => new Promise((r) => setTimeout(r, ms));
async function terbit(teks, balasKe) {
  const c = await api('/me/threads', { media_type: 'TEXT', text: teks, ...(balasKe ? { reply_to_id: balasKe } : {}) }, 'POST');
  await jeda(3000);
  const p = await api('/me/threads_publish', { creation_id: c.id }, 'POST');
  return p.id;
}

let rencana = {};
try { rencana = JSON.parse(readFileSync(FILE, 'utf8')).threads || {}; } catch { }
const e = sah(rencana);
if (e) { catat(`Threads: posting dilewati (${e}).`); process.exit(0); }
if (KERING) { console.log('KERING: lolos pemeriksaan →', JSON.stringify(rencana)); process.exit(0); }
if (!T) { catat('Threads: THREADS_TOKEN belum diisi, posting dilewati.'); process.exit(0); }

try {
  const me = await api('/me', { fields: 'username' });
  if (me.username !== AKUN) { catat(`❌ Threads: token milik @${me.username}, bukan @${AKUN}. Tidak memposting.`); process.exit(0); }
  // Perpanjang masa token (60 hari); catat sisa hari supaya tidak mati diam-diam.
  try {
    const rf = await fetch(`https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(T)}`).then((r) => r.json());
    const hari = Math.round((rf.expires_in || 0) / 86400);
    if (rf.access_token && rf.access_token !== T) catat(`⚠️ Threads: token baru keluar (berlaku ${hari} hari). Perbarui secret THREADS_TOKEN.`);
    else if (hari && hari < 10) catat(`⚠️ Threads: token tinggal ${hari} hari.`);
  } catch { }
  const id = await terbit(rencana.teks);
  const { permalink } = await api(`/${id}`, { fields: 'permalink' });
  catat(`✅ Threads @${AKUN}: ${permalink || id}`);
  if (rencana.balasan) { await jeda(2000); await terbit(rencana.balasan, id); catat('✅ Threads: link ditaruh di balasan sendiri'); }
} catch (err) { catat(`❌ Threads gagal: ${err.message}`); }
