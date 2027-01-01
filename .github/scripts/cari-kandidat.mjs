// Kumpulkan kandidat percakapan publik (Bluesky, Stack Exchange, Mastodon) untuk agen Pencari.
// Tanpa kunci API. Hasil: .kepo-tmp/kandidat.json (maks ~120 item, <= HARI hari).
import { writeFileSync, mkdirSync } from 'node:fs';

const HARI = 21;
const batas = Date.now() - HARI * 864e5;
const Q_BSKY = [
  'graded reader', 'LingQ alternative', 'app to practice reading chinese', 'reading practice japanese',
  'learn korean reading webtoon', 'read novels to learn english', 'belajar bahasa inggris baca novel',
  'belajar mandarin', 'belajar bahasa jepang', 'belajar bahasa korea', 'aplikasi belajar bahasa',
  'HSK reading', 'JLPT reading practice', 'extensive reading language',
];
const SE = [
  ['chinese', 'reading'], ['japanese', 'reading'], ['korean', 'reading'],
  ['languagelearning', 'reading'], ['ell', 'reading novels'],
];
const TAG_MASTO = ['languagelearning', 'learnjapanese', 'learnchinese', 'learnkorean', 'langtwt'];

const ambil = async (url) => {
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'keepo-pencari/1.0' }, signal: AbortSignal.timeout(15000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
};
const pendek = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);
const out = [];
const sudah = new Set();
const tambah = (o) => {
  if (!o.link || sudah.has(o.link) || !(Date.parse(o.tanggal) >= batas)) return;
  sudah.add(o.link); out.push(o);
};

for (const q of Q_BSKY) {
  const j = await ambil(`https://api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(q)}&limit=15&sort=latest`);
  for (const p of j?.posts || []) {
    const id = p.uri.split('/').pop();
    tambah({ sumber: 'bluesky', kueri: q, tanggal: p.record?.createdAt, penulis: p.author?.handle,
      link: `https://bsky.app/profile/${p.author?.handle}/post/${id}`, teks: pendek(p.record?.text),
      balasan: p.replyCount, suka: p.likeCount, uri: p.uri, cid: p.cid,
      root: p.record?.reply?.root || null, bahasa: (p.record?.langs || []).join(',') });
  }
}
for (const [site, q] of SE) {
  const j = await ambil(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=creation&q=${encodeURIComponent(q)}&site=${site}&pagesize=15&filter=withbody`);
  for (const it of j?.items || []) {
    tambah({ sumber: `stackexchange-${site}`, kueri: q, tanggal: new Date(it.creation_date * 1000).toISOString(),
      penulis: it.owner?.display_name, link: it.link, teks: pendek(`${it.title} — ${it.body}`), jawaban: it.answer_count });
  }
}
for (const t of TAG_MASTO) {
  const j = await ambil(`https://mastodon.social/api/v1/timelines/tag/${t}?limit=30`);
  for (const s of j || []) {
    tambah({ sumber: 'mastodon', kueri: `#${t}`, tanggal: s.created_at, penulis: s.account?.acct,
      link: s.url, teks: pendek(s.content), balasan: s.replies_count });
  }
}

out.sort((a, b) => Date.parse(b.tanggal) - Date.parse(a.tanggal));
mkdirSync('.kepo-tmp', { recursive: true });
const per = {};
const pilih = out.filter((o) => { const k = o.sumber.split('-')[0]; per[k] = (per[k] || 0) + 1; return per[k] <= 50; });
writeFileSync('.kepo-tmp/kandidat.json', JSON.stringify(pilih, null, 1));
const hit = out.reduce((m, o) => ((m[o.sumber.split('-')[0]] = (m[o.sumber.split('-')[0]] || 0) + 1), m), {});
console.log(`Kandidat: ${out.length}`, hit);
