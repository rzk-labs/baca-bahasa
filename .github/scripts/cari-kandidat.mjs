// Kumpulkan kandidat percakapan publik (Bluesky, Stack Exchange, Mastodon, Hacker News, Lemmy) untuk agen Pencari.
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
  ['languagelearning', 'reading'], ['ell', 'reading novels'], ['languagelearning', 'app'], ['chinese', 'graded'], ['japanese', 'graded reader'], ['korean', 'app'], ['ell', 'vocabulary reading'],
];
const TAG_MASTO = ['languagelearning', 'learnjapanese', 'learnchinese', 'learnkorean', 'langtwt', 'japanese', 'mandarin', 'gradedreaders', 'tadoku', 'extensivereading'];

const ambil = async (url) => {
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'keepo-pencari/1.0' }, signal: AbortSignal.timeout(15000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
};
const pendek = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 400);
const out = [];
const sudah = new Set();
const RELEVAN = /(learn|learning|study|studying|belajar|practice|latihan|reading|baca|graded|tadoku|vocab|kosakata).{0,60}(japanese|chinese|mandarin|korean|english|language|bahasa|jepang|korea|inggris|kanji|hanzi|hangul)|(japanese|chinese|mandarin|korean|language|bahasa|jepang|korea|kanji|hanzi|hangul).{0,60}(learn|learning|study|belajar|practice|latihan|reading|baca|graded|vocab|app|aplikasi)|LingQ|Readlang|graded reader|JLPT|HSK|TOPIK/i;
const SARING = /^(hackernews|lemmy|mastodon)/;
const tambah = (o) => {
  if (SARING.test(o.sumber) && !RELEVAN.test(o.teks)) return;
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

// Hacker News (Algolia): cerita & komentar terbaru.
for (const q of ['graded reader', 'language learning reading', 'learn japanese reading', 'LingQ', 'learning chinese app']) {
  const j = await ambil(`https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(q)}&tags=(story,comment)&hitsPerPage=10`);
  for (const h of j?.hits || []) {
    tambah({ sumber: 'hackernews', kueri: q, tanggal: h.created_at, penulis: h.author,
      link: `https://news.ycombinator.com/item?id=${h.objectID}`, teks: pendek(h.title || h.comment_text || h.story_text) });
  }
}
// Lemmy (lemmy.world, gabungan banyak server): posting & komentar.
for (const q of ['graded reader', 'language learning app', 'learn japanese', 'learn chinese', 'learn korean', 'extensive reading']) {
  for (const type_ of ['Posts', 'Comments']) {
    const j = await ambil(`https://lemmy.world/api/v3/search?q=${encodeURIComponent(q)}&type_=${type_}&sort=New&limit=10&listing_type=All`);
    for (const it of (type_ === 'Posts' ? j?.posts : j?.comments) || []) {
      const x = it.post, c = it.comment;
      tambah({ sumber: 'lemmy', kueri: q, tanggal: (c || x)?.published, penulis: it.creator?.name,
        link: c ? c.ap_id : x?.ap_id, teks: pendek(c ? `${x?.name} — ${c.content}` : `${x?.name} — ${x?.body || ''}`) });
    }
  }
}

out.sort((a, b) => Date.parse(b.tanggal) - Date.parse(a.tanggal));
mkdirSync('.kepo-tmp', { recursive: true });
const per = {};
const pilih = out.filter((o) => { const k = o.sumber.split('-')[0]; per[k] = (per[k] || 0) + 1; return per[k] <= 50; });
writeFileSync('.kepo-tmp/kandidat.json', JSON.stringify(pilih, null, 1));
const hit = out.reduce((m, o) => ((m[o.sumber.split('-')[0]] = (m[o.sumber.split('-')[0]] || 0) + 1), m), {});
console.log(`Kandidat: ${out.length}`, hit);
