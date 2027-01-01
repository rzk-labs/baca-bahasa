// Posting otomatis ke Bluesky akun Keepo, dengan rem anti-spam.
// Masukan: .kepo-tmp/posting.json = { "sendiri": "<teks posting akun sendiri>",
//   "balas": [{ "uri": "at://...", "teks": "<balasan>" }] }
// Rahasia (GitHub Secrets): BSKY_HANDLE, BSKY_APP_PASSWORD. Kosong = lewati (aman).
// KERING=1 = hanya tampilkan, tidak memposting.
// Rem: maks 3 balasan/hari, tiap orang maks sekali selamanya, teks maks 300 huruf,
// balasan wajib menyebut "made"/"bikin" (jujur pembuat) dan link ?ref=cari-.
import { readFileSync, writeFileSync } from 'node:fs';
import { AtpAgent, RichText } from '@atproto/api';

const MAKS_BALAS = 3;
const KERING = process.env.KERING === '1';
const { BSKY_HANDLE: H, BSKY_APP_PASSWORD: P } = process.env;
const log = [];
const catat = (s) => { console.log(s); log.push(s); };

let rencana;
try { rencana = JSON.parse(readFileSync('.kepo-tmp/posting.json', 'utf8')); } catch { rencana = {}; }
// Antrean balasan pilihan manual (.github/data/antrean-balas.json) didahulukan; yang sudah dibalas otomatis dilewati.
try { const q = JSON.parse(readFileSync('.github/data/antrean-balas.json', 'utf8')); rencana.balas = [...q, ...(rencana.balas || [])]; } catch { }
if (!KERING && (!H || !P)) { catat('BSKY_HANDLE/BSKY_APP_PASSWORD belum diisi: posting dilewati.'); writeFileSync('.kepo-tmp/posting-log.md', log.join('\n')); process.exit(0); }

const agent = new AtpAgent({ service: 'https://bsky.social' });
const publik = new AtpAgent({ service: 'https://api.bsky.app' });
if (!KERING) await agent.login({ identifier: H, password: P });

// Profil akun: pasang logo, nama, dan bio bila belum ada (supaya tidak terlihat seperti bot).
if (!KERING) {
  try {
    const pr = await agent.getProfile({ actor: agent.session.did });
    if (!pr.data.avatar || !pr.data.description) {
      const up = await agent.uploadBlob(readFileSync('icon-512.png'), { encoding: 'image/png' });
      await agent.upsertProfile((old = {}) => ({ ...old, avatar: old.avatar || up.data.blob, displayName: old.displayName && !old.displayName.includes('.bsky.social') ? old.displayName : 'Keepo',
        description: old.description || 'Learn languages by reading 📖 Tap a word = meaning + reading (pinyin, furigana). English · 中文 · 日本語 · 한국어. Free.\nBelajar bahasa lewat membaca. Dibuat founder indie 🇮🇩\nhttps://rzk-labs.github.io/baca-bahasa/?ref=bsky-profil' }));
      catat('✅ Profil dipasang: logo + nama Keepo + bio');
    }
  } catch (err) { catat(`❌ Profil gagal: ${err.message}`); }
}

// Orang yang sudah pernah dibalas akun ini (dari 100 posting terakhir) = jangan dibalas lagi.
const sudahDibalas = new Set();
const hariWIB = (t) => new Date(Date.parse(t) + 7 * 36e5).toISOString().slice(0, 10);
let balasHariIni = 0;
if (!KERING) {
  const feed = await agent.getAuthorFeed({ actor: agent.session.did, limit: 100, filter: 'posts_with_replies' });
  for (const f of feed.data.feed) {
    const p = f.reply?.parent; if (p?.author?.did) sudahDibalas.add(p.author.did);
    if (f.post?.record?.reply && f.post.author?.did === agent.session.did && hariWIB(f.post.record.createdAt) === hariWIB(new Date().toISOString())) balasHariIni++;
  }
}

const sah = (t, balasan) => {
  if (typeof t !== 'string' || !t.trim()) return 'teks kosong';
  if ([...t].length > 300) return 'lebih dari 300 huruf';
  if (balasan && !/made|bikin|buat/i.test(t)) return 'tidak menyebut "aku yang bikin"';
  if (balasan && !/\?ref=cari-/.test(t)) return 'link tanpa ?ref=cari-';
  return '';
};
const kirim = async (teks, reply) => {
  const rt = new RichText({ text: teks });
  if (KERING) { catat(`(kering) ${reply ? 'balas' : 'posting'}: ${teks}`); return 'kering'; }
  await rt.detectFacets(agent);
  const r = await agent.post({ text: rt.text, facets: rt.facets, langs: [/[a-z]{3,}\s(the|and|to|I)\s/i.test(teks) ? 'en' : 'id'], ...(reply ? { reply } : {}) });
  return `https://bsky.app/profile/${H}/post/${r.uri.split('/').pop()}`;
};

if (rencana.sendiri) {
  const e = sah(rencana.sendiri, false);
  if (e) catat(`Posting sendiri ditolak: ${e}`);
  else catat(`✅ Posting sendiri: ${await kirim(rencana.sendiri)}`);
}

let n = balasHariIni; /* rem berlaku per hari WIB (agen jalan 3x sehari) */
if (n) catat(`Sudah ${n} balasan hari ini.`);
const orangHariIni = new Set();
for (const b of (rencana.balas || [])) {
  if (n >= MAKS_BALAS) { catat(`⏭️ Rem ${MAKS_BALAS} balasan/hari tercapai, sisanya dilewati.`); break; }
  const e = sah(b.teks, true);
  if (e) { catat(`⏭️ ${b.uri}: ${e}`); continue; }
  try {
    const th = await publik.app.bsky.feed.getPosts({ uris: [b.uri] });
    const p = th.data.posts[0];
    if (!p) { catat(`⏭️ ${b.uri}: posting tidak ditemukan`); continue; }
    if (sudahDibalas.has(p.author.did) || orangHariIni.has(p.author.did)) { catat(`⏭️ @${p.author.handle}: sudah pernah dibalas`); continue; }
    const parent = { uri: p.uri, cid: p.cid };
    const root = p.record?.reply?.root || parent;
    const url = await kirim(b.teks, { root, parent });
    orangHariIni.add(p.author.did); n++;
    catat(`✅ Balas @${p.author.handle}: ${url}`);
  } catch (err) { catat(`❌ ${b.uri}: ${err.message}`); }
}
writeFileSync('.kepo-tmp/posting-log.md', log.join('\n'));
