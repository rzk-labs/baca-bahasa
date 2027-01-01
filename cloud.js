'use strict';
/* Keepo cloud: akun (login/daftar), sinkron progres, leaderboard mingguan, bagikan cerita. Server: api/ (Cloudflare Worker + D1). */
const BADGE_STAMP = { kepo1: 'kata', kolektor: 'koleksi', koleksi50: 'rak', koleksi100: 'permata', kutubuku: 'baca', lv5: 'level', fire3: 'streak', fire7: 'petir', berani: 'ngomong', perfect: 'sempurna', boss: 'boss', otak: 'otak' }; /* stempel doodle untuk lencana terbuka; Level 5 & Seminggu Nonstop punya stempel sendiri supaya tak kembar */
const API_PROD ='https://kepo-api.rizkachoirunnisa0403.workers.dev'; // Cloudflare Worker (api/)
const API = (() => {
  const q = new URLSearchParams(location.search).get('api');
  if (q) { localStorage.setItem('kepo.api', q); return q; }
  return localStorage.getItem('kepo.api') || API_PROD;
})();
db.acct = db.acct || null; // { token, username, nick, hidden }
const SYNC_KEYS = ['xp', 'xpDay', 'pgDay', 'badges', 'stat', 'days', 'scores', 'vocab', 'weak', 'taps', 'vocabDel', 'books', 'kenal', 'paham', 'bkGone'];
const SYNC_MAX = 340 * 1024; // di bawah MAX_DATA server (400 KB)
const TOMB_TTL = 90 * 864e5;

const API_TMO = 15000; // batas waktu satu permintaan ke server
async function api(path, opt = {}) {
  if (!API) throw new Error('Server akun belum aktif. Coba lagi nanti ya.');
  const demo = !!db.acct && db.acct.token === 'demo'; // mode demo: akun & sosial dijawab lokal (demo.js)
  if (demo && DEMO_RE.test(path)) return demoApi(path, opt);
  const h = { 'Content-Type': 'application/json' };
  if (db.acct && db.acct.token && !demo) h.Authorization = 'Bearer ' + db.acct.token;
  let r, j;
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), API_TMO);
  try {
    r = await fetch(API + path, { method: opt.method || 'GET', headers: h, body: opt.body ? JSON.stringify(opt.body) : undefined, signal: ac.signal });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    throw new Error(ac.signal.aborted ? 'Server terlalu lama menjawab. Coba lagi ya.' : 'Koneksi putus. Coba lagi saat ada internet.');
  } finally { clearTimeout(tm); }
  if (r.status === 401 && db.acct && path !== '/login') { db.acct = null; save(); renderAcct(); }
  if (!r.ok) throw new Error(j.error || 'Server lagi bermasalah.');
  return j;
}
function isoWeekKey(d = new Date()) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear(), w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}
function weekXp() { const wk = isoWeekKey(); return Object.entries(db.xpDay || {}).filter(([d]) => isoWeekKey(new Date(d + 'T12:00:00')) === wk).reduce((a, [, v]) => a + v, 0); }
// taps: kirim maks 1000 kata teratas (ukuran tetap jauh di bawah batas server)
const topTaps = (t, n = 1000) => Object.fromEntries(Object.entries(t && typeof t === 'object' ? t : {}).sort((a, b) => b[1] - a[1]).slice(0, n));
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
// keadaan baca ringan per buku (tanpa teks). Waktu ubah dicatat di db.bkAt saat posisi/penanda berubah.
function bkSnap(b) {
  const marks = (Array.isArray(b.marks) ? b.marks : []).filter(m => m && Number.isFinite(m.p) && Number.isFinite(m.s)).map(m => ({ p: m.p, s: m.s, t: String(m.t || '').slice(0, 80), at: m.at || 0 }));
  const st = { title: b.title, lang: b.lang, pos: b.pos || 0, si: b.si || 0, pct: b.pct == null ? null : (typeof bookPct === 'function' ? bookPct(b) : b.pct), marks };
  if (b.doneAt) st.done = b.doneAt; /* tanda tamat ikut akun: tanpa ini buku tamat di HP lain minta 'Tamatkan' lagi dan XP tamat dobel */
  st.sig = JSON.stringify([st.pos, st.si, st.pct, marks]);
  return st;
}
function bkLocal() {
  const out = {}; if (!isObj(db.bkAt)) db.bkAt = {};
  for (const b of db.books || []) {
    const k = bkKey(b), st = bkSnap(b); let r = db.bkAt[k];
    if (!r || r.sig !== st.sig) db.bkAt[k] = r = { sig: st.sig, at: !r && !st.pos && !st.si && !st.marks.length && !st.done ? 0 : Date.now() };
    st.at = r.at; delete st.sig; out[k] = st;
  }
  return out;
}
function mergeBooks(srvB) {
  const loc = bkLocal(), rem = isObj(srvB) ? srvB : {}, keep = {};
  const open = db.tab === 'baca' && typeof book === 'function' ? book() : null;
  for (const k in rem) {
    const x = rem[k]; if (!isObj(x)) continue;
    const l = loc[k];
    if (!l) { keep[k] = x; continue; }
    if (+x.done > 0) { const bd = db.books.find(y => bkKey(y) === k); if (bd && !bd.doneAt) bd.doneAt = +x.done; } /* tak bergantung waktu ubah: sekali tamat tetap tamat */
    if (!((+x.at || 0) > l.at) || !Number.isFinite(x.pos) || (open && bkKey(open) === k)) continue; // yang terbaru menang; buku yang lagi dibaca tidak digeser
    const b = db.books.find(y => bkKey(y) === k); if (!b) continue;
    b.pos = x.pos; if (!b.opened && x.pos > 0) b.opened = +x.at || Date.now(); b.si = Number.isFinite(x.si) ? x.si : 0; if (x.pct != null) b.pct = x.pct;
    const mx = typeof MARK_MAX === 'number' ? MARK_MAX : 20;
    b.marks = (Array.isArray(x.marks) ? x.marks : []).filter(m => m && Number.isFinite(m.p) && Number.isFinite(m.s)).slice(0, mx).map(m => ({ p: m.p, s: m.s, t: String(m.t || '').slice(0, 140), at: m.at || Date.now() }));
    db.bkAt[k] = { sig: bkSnap(b).sig, at: +x.at };
  }
  if (typeof samakanTamat === 'function') samakanTamat();
  db.bkRemote = keep;
}
const VF = ['t', 'baca', 's', 'ctx', 'base', 'pos'];
const vScore = v => VF.reduce((a, f) => a + String(v[f] || '').length, 0);
function mergeVocabEntry(a, b) {
  const [x, y] = vScore(b) > vScore(a) ? [b, a] : [a, b], o = { ...x };
  for (const f of VF) if (String(y[f] || '').length > String(o[f] || '').length) o[f] = y[f];
  const tp = Math.max(+a.tap || 0, +b.tap || 0); if (tp > 0) o.tap = tp;
  if (a.at && b.at) o.at = Math.min(a.at, b.at); else if (a.at || b.at) o.at = a.at || b.at;
  if ((y.lv || 0) > (o.lv || 0)) { o.lv = y.lv; o.due = y.due; }
  if (a.known || b.known) o.known = a.known || b.known;
  if (String(o.t || '').trim()) delete o.noTr;
  return o;
}
// gabung data server ke db (bukan timpa). true bila tampilan perlu digambar ulang.
function mergeSrv(d) {
  if (!isObj(d)) return false;
  const snap = () => JSON.stringify([db.kenal, db.paham, db.vocab, db.xp, db.badges, (db.books || []).map(b => [b.pos, b.si, b.marks, b.doneAt])]);
  const before = snap(), now = Date.now(), tomb = new Map();
  for (const t of [].concat(Array.isArray(db.vocabDel) ? db.vocabDel : [], Array.isArray(d.vocabDel) ? d.vocabDel : [])) {
    if (!t || !t.k || !(+t.at > now - TOMB_TTL)) continue;
    if (!tomb.has(t.k) || tomb.get(t.k) < +t.at) tomb.set(t.k, +t.at);
  }
  db.vocabDel = [...tomb].map(([k, at]) => ({ k, at }));
  const alive = v => isObj(v) && v.w && !(tomb.has(vocabKey(v.lang, v.w)) && tomb.get(vocabKey(v.lang, v.w)) >= (+v.at || 0));
  const map = new Map(), out = [], onlyMap = new Map(), only = [];
  for (const v of Array.isArray(db.vocab) ? db.vocab : []) {
    if (!alive(v)) continue;
    const k = vocabKey(v.lang, v.w), i = map.get(k);
    if (i == null) { map.set(k, out.length); out.push(v); } else out[i] = mergeVocabEntry(out[i], v);
  }
  for (const v of Array.isArray(d.vocab) ? d.vocab : []) {
    if (!alive(v)) continue;
    const k = vocabKey(v.lang, v.w), i = map.get(k), j = onlyMap.get(k);
    if (i != null) out[i] = mergeVocabEntry(out[i], v);
    else if (j != null) only[j] = mergeVocabEntry(only[j], v);
    else { onlyMap.set(k, only.length); only.push(v); }
  }
  // kata baru dari perangkat lain: urut sesuai waktu tambah (terbaru di atas)
  db.vocab = only.length ? out.concat(only).sort((a, b) => (b.at || 0) - (a.at || 0)) : out;
  if ((+d.xp || 0) > (db.xp || 0)) {
    const gainXp = Math.round(+d.xp - (db.xp || 0)); db.xp = +d.xp; db.lvlSeen = Math.max(db.lvlSeen || 0, level(db.xp)); /* hasil sinkron: tanpa popup Level */
    try { toast(`+${gainXp} XP · dari akunmu di perangkat lain`, 4000); } catch (e) { } /* alasan XP naik tanpa aksi (#1867) */
  }
  if (isObj(d.xpDay)) { for (const k in d.xpDay) { const n = +d.xpDay[k] || 0; if (n > (+db.xpDay[k] || 0)) db.xpDay[k] = n; } const ks = Object.keys(db.xpDay).sort(); while (ks.length > 60) delete db.xpDay[ks.shift()]; }
  if (isObj(d.pgDay)) { if (!isObj(db.pgDay)) db.pgDay = {}; for (const k in d.pgDay) { const n = +d.pgDay[k] || 0; if (n > (+db.pgDay[k] || 0)) db.pgDay[k] = n; } const pk = Object.keys(db.pgDay).sort(); while (pk.length > 60) delete db.pgDay[pk.shift()]; }
  if (Array.isArray(d.badges)) db.badges = [...new Set([...(db.badges || []), ...d.badges])];
  if (Array.isArray(d.days)) db.days = [...new Set([...(db.days || []), ...d.days])].sort().slice(-400);
  if (isObj(d.stat)) for (const k in d.stat) { const n = +d.stat[k] || 0; if (n > (+db.stat[k] || 0)) db.stat[k] = n; }
  if (Array.isArray(d.scores) && d.scores.length > (db.scores || []).length) db.scores = d.scores.slice(-100);
  if (isObj(d.weak)) {
    if (!isObj(db.weak)) db.weak = {};
    for (const k in d.weak) { const s = d.weak[k], l = db.weak[k]; if (isObj(s) && (!l || (+s.at || 0) > (+l.at || 0) || ((+s.at || 0) === (+l.at || 0) && (+s.n || 0) > (+l.n || 0)))) db.weak[k] = s; }
  }
  if (isObj(d.kenal)) {
    if (!isObj(db.kenal)) db.kenal = {};
    for (const k in d.kenal) { const n = +d.kenal[k] || 0; if (n && Math.abs(n) > Math.abs(+db.kenal[k] || 0)) db.kenal[k] = n; }
  }
  if (isObj(d.paham)) {
    if (!isObj(db.paham)) db.paham = {};
    for (const k in d.paham) { const n = +d.paham[k] || 0; if (n && Math.abs(n) > Math.abs(+db.paham[k] || 0)) db.paham[k] = n; }
  }
  mergeTaps(d.taps);
  mergeBooks(d.books);
  // buku yang dihapus di perangkat lain: jangan diunduh ulang (gabung, waktu terbaru menang)
  if (Array.isArray(d.bkGone)) {
    const m = new Map((Array.isArray(db.bkGone) ? db.bkGone : []).map(x => [x.k, +x.at || 0]));
    for (const x of d.bkGone) if (x && x.k && (+x.at || 0) > (m.get(x.k) || 0)) m.set(x.k, +x.at);
    db.bkGone = [...m].map(([k, at]) => ({ k, at })).sort((a, b) => b.at - a.at).slice(0, 200);
  }
  return snap() !== before;
}
// jaga ukuran di bawah MAX_DATA server: pangkas tombstone/buku tertua/taps bila perlu
function fitData(data) {
  const size = () => JSON.stringify(data).length;
  const keepNew = (o, n) => { const ks = Object.keys(o).sort((a, b) => (o[b].at || 0) - (o[a].at || 0)); ks.slice(n).forEach(k => delete o[k]); };
  const stages = [
    () => { data.vocabDel = data.vocabDel.slice().sort((a, b) => b.at - a.at).slice(0, 300); },
    () => keepNew(data.books, 100),
    () => { data.taps = topTaps(data.taps, 300); },
    () => { data.vocabDel = data.vocabDel.slice(0, 50); keepNew(data.books, 30); data.taps = topTaps(data.taps, 100); }
  ];
  for (const s of stages) { if (size() <= SYNC_MAX) break; s(); }
  return data;
}
function progressData() {
  const data = Object.fromEntries(SYNC_KEYS.map(k => [k, k === 'taps' ? topTaps(db.taps) : db[k]]));
  const loc = bkLocal(), books = { ...(isObj(db.bkRemote) ? db.bkRemote : {}) };
  for (const k in loc) if (loc[k].at > 0 || loc[k].done || books[k]) books[k] = loc[k];
  data.books = books;
  data.vocabDel = (Array.isArray(db.vocabDel) ? db.vocabDel : []).filter(t => t && +t.at > Date.now() - TOMB_TTL);
  return fitData(data);
}
const dataSig = () => JSON.stringify(progressData()) + db.acct.hidden + db.acct.nick;
// gabung ketukan: angka terbesar per kunci 'bahasa|kata'
function mergeTaps(srv) {
  if (!srv || typeof srv !== 'object') return;
  if (!db.taps || typeof db.taps !== 'object') db.taps = {};
  for (const k in srv) { const n = +srv[k] || 0; if (n > (+db.taps[k] || 0)) db.taps[k] = n; }
}
let lastSync = '', syncCur = null, lastPull = 0, booksChecked = false;
const SYNC_GAP = 5 * 60 * 1000; // sinkron otomatis maks tiap 5 menit (kecuali ada perubahan / tombol manual)
// status tarik buku dari akun: '' | 'load' | 'fail' (dibaca ui.js untuk baris status)
var bkState = '', bkSkip = false; // bkSkip: pengguna pilih 'Lanjut tanpa menunggu'
function bkSet(v) { if (bkSkip && v === 'fail') v = ''; if (bkState === v) return; bkState = v; if (typeof refreshPills === 'function') refreshPills(); if (db.tab === 'rak' && !document.body.classList.contains('reading')) syncRefresh(true); }
function syncRefresh(force) {
  if (!force && !$('#sheet').classList.contains('hide')) return;
  const typing = document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName);
  if (db.tab === 'rak' || db.tab === 'home' || (db.tab === 'kata' && typeof kataSeg !== 'undefined' && kataSeg === 'simpan' && !typing)) setTab(db.tab);
}
async function doSync(opt) {
  if (navigator.onLine === false) { if (opt.manual) throw new Error('Lagi offline. Coba lagi saat ada internet ya.'); return false; }
  const r = opt.pre || await api('/me');
  lastPull = Date.now();
  if (opt.profile && r.user) { db.acct.nick = r.user.nick; db.acct.hidden = r.user.hidden; renderAcct(); }
  if (r.user && 'publik' in r.user) { db.acct.publik = !!r.user.publik; db.acct.hideTitles = !!r.user.hideTitles; db.acct.premium = !!r.user.premium; }
  const changed = mergeSrv(r.data); save();
  const data = progressData(), sig = JSON.stringify(data) + db.acct.hidden + db.acct.nick;
  if (opt.manual || sig !== lastSync) { // tanpa perubahan sejak sinkron terakhir: tidak kirim (kecuali tombol manual)
    await api('/sync', { method: 'PUT', body: { data, xp: db.xp, weekXp: weekXp(), hidden: !!db.acct.hidden, nick: db.acct.nick, profile: profileData() } });
    lastSync = sig;
  }
  if (changed && !opt.noRefresh) syncRefresh(opt.manual);
  if (opt.manual || !booksChecked) { booksChecked = true; syncBooks().catch(() => { booksChecked = false; }); } // daftar buku: sekali per buka app (atau tombol manual)
  return changed;
}

/* ---------- Buku di akun: teks buku disimpan terkompresi (gzip) di server ---------- */
const BKC = 590 * 1024; // potongan per unggahan (server: maks 600 KB)
const canGz = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
const hexOf = buf => [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');
async function bookKey(b) { return hexOf(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bkKey(b)))).slice(0, 40); }
async function gzB64(str) {
  const buf = await new Response(new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const u = new Uint8Array(buf); let bin = '';
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function unGzB64(s) {
  const u = Uint8Array.from(atob(s), c => c.charCodeAt(0));
  return await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
async function uploadBook(b) {
  const paras = (await getText(b.id) || []).filter(p => !imgOf(p)); if (!Array.isArray(paras) || !paras.length) return false; /* gambar buku tak ikut cadangan */
  const data = await gzB64(JSON.stringify(paras)), key = await bookKey(b), n = Math.ceil(data.length / BKC);
  const meta = { title: b.title, lang: b.lang, added: b.added || Date.now() };
  for (let i = 0; i < n; i++) await api(`/books/${key}?i=${i}&n=${n}`, { method: 'PUT', body: { data: data.slice(i * BKC, (i + 1) * BKC), size: data.length, meta } });
  b.cloud = Date.now(); save(); return true;
}
// dipanggil dari hapusBuku (ui.js) setelah buku benar-benar dihapus di perangkat ini
async function bookGone(b) {
  if (!b || !canGz) return;
  const k = await bookKey(b);
  db.bkGone = [{ k, at: Date.now() }, ...(Array.isArray(db.bkGone) ? db.bkGone : []).filter(x => x.k !== k)].slice(0, 200); save();
  if (db.acct && API) api(`/books/${k}`, { method: 'DELETE' }).catch(() => { });
}
let bkBusy = false;
async function syncBooks() {
  if (!db.acct || !API || !canGz || bkBusy || navigator.onLine === false) {
    // jangan tertinggal 'Memuat…' kalau sinkron tidak jalan
    if (bkState === 'load' && !bkBusy) bkSet((db.books || []).length || !db.acct ? '' : 'fail');
    return;
  }
  bkBusy = true;
  if (!(db.books || []).length) bkSet('load');
  let bad = false;
  const tmo = setTimeout(() => { if (bkState === 'load' && !(db.books || []).length) bkSet('fail'); }, 8000);
  try {
    const rem = (await api('/books')).books || [];
    const remKeys = new Set(rem.map(x => x.key));
    const gone = new Map((Array.isArray(db.bkGone) ? db.bkGone : []).map(x => [x.k, +x.at || 0]));
    const loc = new Map(); for (const b of db.books || []) loc.set(await bookKey(b), b);
    // naik: buku di perangkat ini yang belum ada di akun (kecuali dihapus setelah buku ini ditambahkan)
    for (const [k, b] of loc) {
      if (remKeys.has(k) || (gone.get(k) || 0) > (b.added || 0)) continue;
      try { await uploadBook(b); } catch (e) { if (/penuh|besar/i.test(e.message)) { toast(e.message, 5000); break; } }
    }
    // turun: buku di akun yang belum ada di perangkat ini
    let added = 0, failed = 0;
    for (const x of rem) {
      if (loc.has(x.key) || (gone.get(x.key) || 0) > (x.at || 0)) continue;
      try {
        const r = await api(`/books/${x.key}`), paras = JSON.parse(await unGzB64(r.data));
        if (!Array.isArray(paras) || !paras.length) continue;
        const id = 'b' + Date.now().toString(36) + added;
        await putText(id, paras);
        db.books.push({ id, title: r.meta.title || 'Tanpa judul', lang: r.meta.lang || 'en', pos: 0, si: 0, total: 0, v: 2, added: r.meta.added || Date.now(), opened: +r.meta.opened || 0, cloud: Date.now() });
        added++; save();
      } catch (e) { failed++; }
    }
    if (failed && !added && !(db.books || []).length) bad = true;
    else if (failed) toast('Sebagian buku belum bisa dimuat.', 6000, { label: 'Coba lagi', fn: () => { syncBooks().catch(() => { }); } });
    if (added) { mergeBooks({ ...(db.bkRemote || {}) }); save(); toast(`${added} buku dipulihkan dari akun.`); syncRefresh(true); }
  } catch (e) { bad = true; } finally { clearTimeout(tmo); bkBusy = false; bkSet(bad && !(db.books || []).length ? 'fail' : ''); }
}
// satu proses sinkron pada satu waktu (kunci sederhana): tarik → gabung → kirim
async function runSync(opt = {}) {
  if (!db.acct || !API) return false;
  if (syncCur) { if (!opt.force) return false; try { await syncCur; } catch (e) { } }
  syncCur = doSync(opt);
  try { return await syncCur; } finally { syncCur = null; }
}
const pushSync = force => runSync({ force: !!force, noRefresh: true });
/* Masuk dengan Apple/Google: hanya di app iOS (jembatan native "keepoAuth" di KeepoApp.swift). Native mengembalikan ID token lewat window.__keepoAuth. */
const hasNativeSso = () => !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.keepoAuth);
let ssoWait = null;
window.__keepoAuth = (provider, idToken, nick, error, code) => { const w = ssoWait; ssoWait = null; if (!w || w.provider !== provider) return; if (idToken) w.ok({ idToken, nick: nick || '', code: code || '' }); else w.no(new Error(error || 'Dibatalkan.')); };
function ssoToken(provider) {
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
  return new Promise((ok, no) => {
    ssoWait = { provider, ok: r => ok({ ...r, nonce }), no };
    setTimeout(() => { if (ssoWait && ssoWait.provider === provider) { ssoWait = null; no(new Error('Terlalu lama menjawab. Coba lagi ya.')); } }, 180000);
    window.webkit.messageHandlers.keepoAuth.postMessage({ provider, nonce });
  });
}
async function ssoLogin(provider) {
  const t = await ssoToken(provider);
  const res = await api('/login/sso', { method: 'POST', body: { provider, idToken: t.idToken, nonce: t.nonce, nick: t.nick, code: t.code } });
  await afterLogin(res);
  if (res.baru) { sfx('win'); confetti(50); }
}
async function ssoLink(provider) {
  const t = await ssoToken(provider);
  await api('/me/tautkan', { method: 'POST', body: { provider, idToken: t.idToken, nonce: t.nonce } });
  toast(provider === 'apple' ? 'Apple terhubung ke akunmu' : 'Google terhubung ke akunmu');
}
async function afterLogin(res) {
  delete db.keluar;
  db.acct = { token: res.token, username: res.user.username, nick: res.user.nick, hidden: !!res.user.hidden, publik: !!res.user.publik, hideTitles: !!res.user.hideTitles, premium: !!res.user.premium };
  const had = !!(res.data && (res.data.xp || (res.data.vocab || []).length));
  save();
  if (!(db.books || []).length) bkSet('load');
  try { await runSync({ force: true, pre: { data: res.data }, noRefresh: true }); } catch (e) { }
  toast(`Hai ${db.acct.nick}! ${had ? 'Progres kamu sudah digabung dengan akun' : 'Progres di HP ini disimpan ke akun'}`);
  closeSheet(); setTab(db.tab || 'rak');
  // catatan jujur: tampil sekali saja setelah login
  if (!localStorage.getItem('kepo.noteAkun2')) { try { localStorage.setItem('kepo.noteAkun2', '1'); } catch (e) { } noteAkunWhenReady(0); }
}
// toast catatan: tunggu Home tidak kosong/memuat (maks ~20 detik), lalu hilang sendiri
let noteShown = false;
function noteAkunWhenReady(n) {
  if (bkState === 'load' || !(db.books || []).length) { if (n < 20) setTimeout(() => noteAkunWhenReady(n + 1), 1000); return; }
  if (noteShown || db.tab !== 'rak' || document.body.classList.contains('reading') || !$('#sheet').classList.contains('hide')) { if (n < 20) setTimeout(() => noteAkunWhenReady(n + 1), 1000); return; }
  noteShown = true; // sekali per sesi
  toast(NOTE_AKUN.replace(/&amp;/g, '&'), 4000);
}
const syncDue = () => !lastPull || Date.now() - lastPull >= SYNC_GAP;
const syncQuiet = () => { if (db.acct) runSync().catch(() => { }); };
let sigAt = '', sigTm = 0;
// ada perubahan data: tunggu tenang 8 detik (debounce) lalu kirim sekali. Cek sidik lokal gratis (tanpa jaringan).
setInterval(() => {
  if (!db.acct || document.visibilityState !== 'visible') return;
  const s = dataSig();
  if (s === lastSync) { sigAt = s; clearTimeout(sigTm); sigTm = 0; return; }
  if (s !== sigAt) { sigAt = s; clearTimeout(sigTm); sigTm = setTimeout(() => { sigTm = 0; if (db.acct && dataSig() !== lastSync) syncQuiet(); }, 8000); }
}, 4000);
// tanpa perubahan: tarik dari server paling cepat tiap 5 menit
setInterval(() => { if (db.acct && document.visibilityState === 'visible' && syncDue()) syncQuiet(); }, 60000);
addEventListener('visibilitychange', () => {
  if (!db.acct) return;
  if (document.visibilityState === 'visible') { if (syncDue()) syncQuiet(); }
  else if (dataSig() !== lastSync) pushSync().catch(() => { });
});
addEventListener('online', () => { if (db.acct && (syncDue() || dataSig() !== lastSync)) syncQuiet(); });

/* ---------- Catatan jujur & cadangan penanda (tanpa teks buku) ---------- */
const NOTE_AKUN = 'Kata, XP, dan buku ikut akunmu.';
const bkKey = b => (b.lang || '') + '|' + String(b.title || '').trim().toLowerCase();
function bkCard() {
  return `<div class="set-row"><div class="mut sm">Kalau masuk akun, semuanya tersimpan otomatis. Cadangan file ini untuk yang tidak pakai akun. Teks buku tidak ikut: impor ulang filenya, lalu pulihkan.</div>
    <div class="row"><button class="sec" id="bkOut" type="button">Simpan cadangan (kata, penanda, posisi)</button></div>
    <div class="row"><button class="sec" id="bkIn" type="button">Pulihkan dari cadangan</button></div>
    <input type="file" id="bkFile" accept="application/json,.json" hidden></div>`;
}
function bkWire() {
  const o = $('#bkOut'), i = $('#bkIn'), f = $('#bkFile'); if (!o || !i || !f) return;
  o.onclick = bkSave; i.onclick = () => f.click();
  f.onchange = () => { const file = f.files && f.files[0]; f.value = ''; if (file) bkRestore(file); };
}
function bkSave() {
  const list = (db.books || []).map(b => ({ title: b.title, lang: b.lang, pos: b.pos || 0, si: b.si || 0, pct: typeof bookPct === 'function' ? bookPct(b) : b.pct, marks: (Array.isArray(b.marks) ? b.marks : []).map(m => ({ p: m.p, s: m.s, t: m.t, at: m.at })) }));
  const vocab = Array.isArray(db.vocab) ? db.vocab.filter(isObj) : [];
  if (!list.length && !vocab.length && !(db.xp > 0)) return toast('Belum ada data buat dicadangkan.');
  // v2: tambah data belajar (tanpa token/akun)
  const out = { kepo: 'cadangan-penanda', v: 2, at: Date.now(), books: list, vocab, kenal: isObj(db.kenal) ? db.kenal : {} };
  for (const k of ['xp', 'xpDay', 'pgDay', 'badges', 'days', 'stat']) if (db[k] != null) out[k] = db[k];
  const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  const u = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = u; a.download = 'kepo-cadangan.json'; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 2000);
  try { localStorage.setItem('kepo.bkDone', '1'); } catch (e) { }
  toast('Cadangan tersimpan');
}
async function bkRestore(file) {
  let d; try { d = JSON.parse(await file.text()); } catch (e) { d = null; }
  if (!d || d.kepo !== 'cadangan-penanda' || !Array.isArray(d.books)) return toast('Ini bukan file cadangan Keepo.', 4000);
  let hit = 0, miss = 0, added = 0, words = 0;
  for (const x of d.books) {
    if (!x || typeof x !== 'object') continue;
    const b = (db.books || []).find(y => bkKey(y) === bkKey(x));
    if (!b) { miss++; continue; }
    hit++;
    // posisi: hanya diisi kalau buku di HP ini belum dibaca (tidak menimpa)
    if (!(b.pos > 0) && !(b.si > 0) && Number.isFinite(x.pos) && x.pos > 0) { b.pos = x.pos; b.si = Number.isFinite(x.si) ? x.si : 0; if (x.pct != null) b.pct = x.pct; }
    const cur = Array.isArray(b.marks) ? b.marks : [];
    for (const m of Array.isArray(x.marks) ? x.marks : []) {
      if (!m || !Number.isFinite(m.p) || !Number.isFinite(m.s)) continue;
      if (cur.some(c => c.p === m.p && c.s === m.s)) continue;
      if (cur.length >= (typeof MARK_MAX === 'number' ? MARK_MAX : 20)) break;
      cur.push({ p: m.p, s: m.s, t: String(m.t || '').slice(0, 140), at: m.at || Date.now() }); added++;
    }
    b.marks = cur;
  }
  if (+d.v >= 2) {
    // kata: tambah lalu gabung duplikat (data yang ada tidak ditimpa); XP ambil yang lebih besar
    if (!Array.isArray(db.vocab)) db.vocab = [];
    const have = new Set(db.vocab.filter(isObj).map(v => vocabKey(v.lang, v.w))), seen = new Set();
    for (const v of Array.isArray(d.vocab) ? d.vocab : []) {
      if (!isObj(v) || !v.w || !v.lang) continue;
      const k = vocabKey(v.lang, v.w);
      if (!have.has(k) && !seen.has(k)) words++;
      seen.add(k); untombVocab(v.lang, v.w);
      db.vocab.push({ ...v });
    }
    dedupeVocab();
    if (isObj(d.kenal)) {
      if (!isObj(db.kenal)) db.kenal = {};
      for (const k in d.kenal) { const n = +d.kenal[k] || 0; if (n && Math.abs(n) > Math.abs(+db.kenal[k] || 0)) db.kenal[k] = n; }
    }
    if ((+d.xp || 0) > (db.xp || 0)) { db.xp = +d.xp; db.lvlSeen = Math.max(db.lvlSeen || 0, level(db.xp)); }
    if (isObj(d.xpDay)) { if (!isObj(db.xpDay)) db.xpDay = {}; for (const k in d.xpDay) { const n = +d.xpDay[k] || 0; if (n > (+db.xpDay[k] || 0)) db.xpDay[k] = n; } }
    if (isObj(d.pgDay)) { if (!isObj(db.pgDay)) db.pgDay = {}; for (const k in d.pgDay) { const n = +d.pgDay[k] || 0; if (n > (+db.pgDay[k] || 0)) db.pgDay[k] = n; } }
    if (Array.isArray(d.badges)) db.badges = [...new Set([...(db.badges || []), ...d.badges])];
    if (Array.isArray(d.days)) db.days = [...new Set([...(db.days || []), ...d.days])].sort().slice(-400);
    if (isObj(d.stat)) { if (!isObj(db.stat)) db.stat = {}; for (const k in d.stat) { const n = +d.stat[k] || 0; if (n > (+db.stat[k] || 0)) db.stat[k] = n; } }
  }
  save();
  const bits = [];
  if (+d.v >= 2) bits.push(`${words} kata`);
  bits.push(`${added} penanda`);
  const tail = miss ? `. ${miss} buku belum ada di HP ini (impor dulu, lalu pulihkan lagi)` : '';
  toast(hit || words ? `Beres: ${bits.join(' & ')} dipulihkan${tail}.` : 'Belum ada bukunya di HP ini. Impor bukunya dulu, lalu pulihkan lagi.', 5000);
}

/* ---------- UI akun ---------- */
const initial = n => (n || '?').trim().charAt(0).toUpperCase();
function renderAcct() {
  const slot = $('#acctSlot'); if (!slot) return;
  if (!API) { slot.innerHTML = ''; return; }
  slot.innerHTML = db.acct ? `<button class="avatar" id="acctBtn" aria-label="Profil dan akun ${esc(db.acct.nick)}" title="Profil"><span class="av-i">${esc(initial(db.acct.nick))}</span><span class="av-p">${ico('user')}<span class="hbl">Profil</span></span></button>` : `<button class="pill login" id="acctBtn">Masuk</button>`;
  $('#acctBtn').onclick = openAccount;
}
/* pesan gagal masuk/daftar: ramah + satu langkah lanjut */
function friendlyAuthError(err) {
  const t = String((err && err.message) || '');
  if (/koneksi putus|failed to fetch|network|server lagi bermasalah|server akun belum/i.test(t)) return { t: 'Lagi tidak bisa tersambung. Bacaanmu tetap aman di HP.', act: 'retry' };
  if (/tidak dikenal/i.test(t)) return { t: 'Username itu belum terdaftar.', act: 'daftar' };
  if (/username atau password salah/i.test(t)) return { t: 'Password belum pas. Cek ejaannya, ya.', act: 'retry' };
  if (/sudah dipakai/i.test(t)) return { t: 'Username itu sudah dipakai.', act: 'masuk' };
  if (/username 3|username ini khusus|sudah dicadangkan|password minimal/i.test(t)) return { t, act: null };
  return { t: 'Belum berhasil. Coba lagi sebentar lagi.', act: 'retry' };
}
const ERR_BTN = { retry: 'Coba lagi', daftar: 'Daftar', masuk: 'Masuk', skip: 'Lanjut tanpa akun' };
/* Keluar: sheet 2 pilihan. 'Keluar saja' = data HP tetap; 'Keluar & bersihkan HP' = hapus buku/kata/XP lokal hanya setelah sinkron sukses */
const WIPE_KEYS = [...SYNC_KEYS, 'cur', 'bkRemote', 'sentLooks'];
async function syncBeforeOut() {
  if (navigator.onLine === false) throw new Error('offline');
  await runSync({ force: true, manual: true });
  await syncBooks();
  if (canGz && (db.books || []).some(b => b && !b.cloud)) throw new Error('buku belum naik');
}
async function wipeLocal() {
  for (const b of db.books || []) { try { await delText(b.id); } catch (e) { } try { localStorage.removeItem('kepo_sesi_' + b.id); } catch (e) { } }
  const d = DEF();
  for (const k of WIPE_KEYS) { if (k in d) db[k] = d[k]; else delete db[k]; }
  db.xp = 0; db.taps = {};
}
async function finishOut(wipe) {
  try { await api('/logout', { method: 'POST' }); } catch (e) { }
  if (wipe) await wipeLocal();
  db.acct = null; db.keluar = 1; lastSync = ''; lastPull = 0; booksChecked = false; save(); closeSheet();
  toast(wipe ? 'Kamu sudah keluar. HP ini sudah dibersihkan.' : 'Kamu sudah keluar. Progres tetap ada di HP ini.');
  setTab(db.tab || 'rak');
}
function wipeCount() {
  const b = (db.books || []).length, k = (db.vocab || []).length;
  return { b, k, t: b || k ? `${b} buku & ${k} entri kata` : '' };
}
function openLogout() {
  const wc = wipeCount();
  openSheet(`<div class="sh-head"><h2>Keluar dari akun?</h2>${closeBtn}</div>
    <div class="mut sm">Progresmu disinkron dulu sebelum keluar.</div>
    <div class="set-row set-acts"><button class="pri full" id="loStay" type="button">Keluar saja</button><div class="mut sm center">Buku, kata, dan XP tetap ada di HP ini.</div>
    <button class="sec full" id="loWipe" type="button">Keluar & bersihkan HP</button><div class="mut sm center" id="loCount">${wc.t ? `Menghapus ${wc.t} dari HP ini. Semuanya sudah ada di akunmu.` : 'HP ini sudah kosong.'}</div></div>
    <div class="sm" id="loWarn" role="alert" style="margin-top:10px;color:var(--ink);font-weight:600;background:var(--hl);border-radius:10px;padding:10px 12px" hidden>Sinkron gagal. ${wc.t ? `${wc.t} di HP ini bisa hilang permanen kalau belum masuk akun.` : 'Data yang belum tersimpan di akun bisa hilang permanen.'}<div class="set-acts" style="margin-top:8px"><button class="sec full" id="loForce" type="button">Tetap bersihkan & keluar</button><button class="sec full" id="loBack" type="button">Batal</button></div></div>`, 'Keluar dari akun');
  const busy = on => $$('#loStay,#loWipe,#loForce,#loBack').forEach(b => b.disabled = on);
  $('#loStay').onclick = async () => { busy(true); $('#loStay').textContent = 'Menyinkron…'; try { await runSync({ force: true, manual: true }); } catch (e) { } await finishOut(false); };
  $('#loWipe').onclick = async () => {
    busy(true); $('#loWipe').textContent = 'Menyinkron…';
    try { await syncBeforeOut(); } catch (e) { busy(false); $('#loWipe').textContent = 'Keluar & bersihkan HP'; $('#loWarn').hidden = false; return; }
    await finishOut(true);
  };
  $('#loForce').onclick = async () => { busy(true); $('#loForce').textContent = 'Membersihkan…'; await finishOut(true); };
  $('#loBack').onclick = closeSheet;
}
function openAccount(mode) {
  if (db.acct) {
    openSheet(`<div class="sh-head"><h2>Akun kamu</h2>${closeBtn}</div>
      <div class="acct-card"><div class="avatar big">${esc(initial(db.acct.nick))}</div><div><b>${esc(db.acct.nick)}</b><div class="mut sm">@${esc(db.acct.username)}</div></div></div>
      ${db.acct.premium ? '<div class="set-row"><div class="eyebrow">Paket</div><div class="sm">Paket: <span class="hl-prem">Premium (khusus owner)</span></div></div>' : ''}
      <div class="set-row"><div class="eyebrow">Nama di leaderboard</div><input id="aNick" maxlength="24" value="${esc(db.acct.nick)}"></div>
      <div class="set-row"><div class="eyebrow">Leaderboard</div><div class="seg" id="aHide"><button data-v="0" class="${db.acct.hidden ? '' : 'on'}">${ico('trophy')}Tampilkan aku</button><button data-v="1" class="${db.acct.hidden ? 'on' : ''}">${ico('eyeoff')}Sembunyikan</button></div></div>
      <div class="set-row"><div class="eyebrow">Profil sosial</div><div class="seg" id="aPub"><button data-v="0" class="${db.acct.publik ? '' : 'on'}">Privat</button><button data-v="1" class="${db.acct.publik ? 'on' : ''}">Publik</button></div>
        <div class="mut sm" style="margin-top:6px">Publik: orang lain bisa cari kamu dan lihat buku yang sedang kamu baca. Teks buku tidak pernah dibagikan.</div>
        <label class="row" style="gap:8px;margin-top:8px;align-items:center"><input type="checkbox" id="aHideT" style="width:auto" ${db.acct.hideTitles ? 'checked' : ''}> <span class="sm">Sembunyikan judul buku</span></label>
        <div class="row" style="margin-top:8px"><button class="sec" id="aMe">Lihat profilku</button></div></div>
      <div class="mut sm">${NOTE_AKUN}</div>${bkCard()}
      ${remHtml()}
      <div class="row"><button class="sec" id="aSync">Sinkron sekarang</button><button class="pri" id="aOut">Keluar</button></div>
      <div class="sm" id="aSyncErr" role="alert" style="margin-top:10px;color:var(--ink);font-weight:600;background:var(--hl);border-radius:10px;padding:10px 12px" hidden>Belum bisa sinkron. Progres aman.<div class="row" style="margin-top:8px"><button class="sec" type="button" id="aSyncRetry">Coba lagi</button></div></div>
      <div class="set-row"><div class="eyebrow">Hapus akun</div><div class="mut sm">Akun, XP, kata, dan buku yang dibagikan dihapus dari server. Data di HP ini tetap ada.</div><div class="row"><button class="sec" id="aDel" type="button">Hapus akun permanen</button></div></div>`);
    bkWire(); remWire();
    const setSocial = async () => { try { await api('/social', { method: 'PUT', body: { publik: !!db.acct.publik, hideTitles: !!db.acct.hideTitles } }); save(); } catch (e) { toast(e.message); } };
    $$('#aPub button').forEach(b => b.onclick = () => { db.acct.publik = b.dataset.v === '1'; $$('#aPub button').forEach(x => x.classList.toggle('on', x === b)); setSocial().then(() => toast(db.acct.publik ? 'Profilmu sekarang publik.' : 'Profilmu sekarang privat.')); });
    $('#aHideT').onchange = e => { db.acct.hideTitles = e.target.checked; setSocial(); };
    $('#aMe').onclick = () => openProfile(db.acct.username);
    $('#aNick').onchange = e => { const v = e.target.value.trim(); if (v) { db.acct.nick = v.slice(0, 24); save(); renderAcct(); pushSync(true).catch(err => toast(err.message)); } };
    $$('#aHide button').forEach(b => b.onclick = () => { db.acct.hidden = b.dataset.v === '1'; save(); $$('#aHide button').forEach(x => x.classList.toggle('on', x === b)); pushSync(true).catch(err => toast(err.message)); });
    const doSync = async () => { const er = $('#aSyncErr'); if (er) er.hidden = true; try { const ch = await runSync({ force: true, manual: true }); toast(ch ? 'Tersinkron. Data dari perangkat lain sudah digabung.' : 'Tersinkron'); } catch (e) { if (er && er.isConnected) er.hidden = false; else toast('Belum bisa sinkron. Progres aman.'); } };
    $('#aSync').onclick = doSync; $('#aSyncRetry').onclick = doSync;
    let delArm = 0;
    $('#aDel').onclick = async () => {
      const x = $('#aDel');
      if (Date.now() - delArm > 6000) { delArm = Date.now(); x.textContent = 'Yakin? Ketuk lagi untuk hapus'; setTimeout(() => { if (x.isConnected && Date.now() - delArm >= 6000) x.textContent = 'Hapus akun permanen'; }, 6100); return; }
      x.disabled = true; x.textContent = 'Menghapus…';
      try { await api('/me', { method: 'DELETE' }); db.acct = null; save(); closeSheet(); toast('Akunmu sudah dihapus. Progres di HP ini tetap ada.'); setTab(db.tab || 'rak'); }
      catch (e) { x.disabled = false; x.textContent = 'Hapus akun permanen'; toast(e.message || 'Gagal hapus, coba lagi'); }
    };
    $('#aOut').onclick = openLogout;
    return;
  }
  let m = mode === 'daftar' ? 'daftar' : 'masuk', fails = 0;
  const draw = () => {
    openSheet(`<div class="sh-head"><h2>${m === 'masuk' ? 'Masuk' : 'Buat akun'}</h2>${closeBtn}</div>
      <div class="hello-sub">${spot('happy')}<div class="mut sm">${m === 'masuk' ? 'Lanjutkan progresmu di HP mana pun.' : 'Simpan XP & streak, ikut leaderboard, dan bagikan cerita ke teman.'}</div></div>
      ${hasNativeSso() ? `<div class="row" style="flex-direction:column;gap:10px;margin-top:14px"><button class="pri" type="button" id="aApple" style="background:#000;color:#fff"> Lanjut dengan Apple</button>${(window.__keepoSso || {}).google ? '<button class="sec" type="button" id="aGoogle">Lanjut dengan Google</button>' : ''}</div><div class="mut sm" style="text-align:center;margin-top:10px">atau pakai username</div>` : ''}
      <div class="seg" id="aMode"><button data-v="masuk" class="${m === 'masuk' ? 'on' : ''}">Masuk</button><button data-v="daftar" class="${m === 'daftar' ? 'on' : ''}">Daftar</button></div>
      <form id="aForm" autocomplete="on">
        <label class="eyebrow" style="display:block;margin-top:14px">Username<input id="aU" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="huruf kecil, angka, _" required></label>
        ${m === 'daftar' ? `<label class="eyebrow" style="display:block;margin-top:12px">Nama panggilan<input id="aN" maxlength="24" placeholder="Tampil di leaderboard"></label>` : ''}
        <label class="eyebrow" style="display:block;margin-top:12px">Password<input id="aP" type="password" name="password" autocomplete="${m === 'masuk' ? 'current-password' : 'new-password'}" placeholder="min. 6 karakter" required></label>
        <div class="sm" id="aErr" role="alert" style="margin-top:12px;color:var(--ink);font-weight:600;background:var(--hl);border-radius:10px;padding:10px 12px" hidden><span id="aErrT"></span><div class="row" style="margin-top:8px"><button class="sec" type="button" id="aErrBtn"></button></div></div>
        <div class="row"><button class="pri" type="submit" id="aGo">${m === 'masuk' ? 'Masuk' : 'Daftar & masuk'}</button></div>
      </form>
      <div class="set-row"><div class="mut sm">Mau lihat Sosial & peringkat dulu tanpa akun?</div><div class="row"><button class="sec" type="button" id="aDemo">Coba mode demo</button></div></div>`);
    for (const [id, pv] of [['#aApple', 'apple'], ['#aGoogle', 'google']]) { const b = $(id); if (b) b.onclick = async () => { b.disabled = true; try { await ssoLogin(pv); } catch (e) { if (!/Dibatalkan/.test(e.message)) toast(e.message, 5000); b.disabled = false; } }; }
    $('#aDemo').onclick = () => startDemo().catch(e => toast(e.message));
    $$('#aMode button').forEach(b => b.onclick = () => { m = b.dataset.v; draw(); });
    const clearErr = () => { const el = $('#aErr'); if (el) { el.hidden = true; $('#aErrT').textContent = ''; } };
    $$('#aForm input').forEach(i => i.addEventListener('input', clearErr));
    $('#aForm').onsubmit = async e => {
      e.preventDefault(); const bt = $('#aGo'); bt.disabled = true; clearErr();
      try {
        const body = { username: $('#aU').value.trim(), password: $('#aP').value };
        if (typeof isDemoLogin === 'function' && isDemoLogin(body.username, body.password)) { await startDemo(); return; }
        if (m === 'daftar' && typeof DEMO_USER === 'string' && body.username.toLowerCase() === DEMO_USER) throw new Error('Username sudah dipakai.');
        if (m === 'daftar') body.nick = ($('#aN').value || '').trim();
        await afterLogin(await api(m === 'masuk' ? '/login' : '/signup', { method: 'POST', body }));
        if (m === 'daftar') { sfx('win'); confetti(50); }
      } catch (err) {
        fails++;
        const f = friendlyAuthError(err); let act = f.act;
        if (fails >= 2 && act === 'retry') act = 'skip';
        const el = $('#aErr');
        if (!el) toast(f.t, 5000);
        else {
          $('#aErrT').textContent = act === 'skip' ? 'Belum berhasil juga. Bacaanmu tetap jalan tanpa akun.' : f.t;
          const eb = $('#aErrBtn'); eb.hidden = !act; if (act) eb.textContent = ERR_BTN[act];
          eb.onclick = () => {
            if (act === 'retry') $('#aForm').requestSubmit();
            else if (act === 'skip') closeSheet();
            else { const u = $('#aU').value; m = act; draw(); $('#aU').value = u; }
          };
          el.hidden = false;
        }
        bt.disabled = false;
      }
    };
  };
  draw();
}

/* ---------- Leaderboard ---------- */
const lbRow = (r, me) => `<div class="lb-row${me ? ' me' : ''}"><span class="rk">${r.rank <= 3 ? `<span class="medal m${r.rank}" aria-label="Peringkat ${r.rank}">${r.rank}</span>` : '#' + r.rank}</span><span class="avatar">${esc(initial(r.nick))}</span><b>${esc(r.nick)}</b><span class="xp">${r.week_xp} XP</span></div>`;
async function homeLeaderboard() {
  const host = $('#lbHome'); if (!host) return;
  if (!API) { host.remove(); return; }
  if (!db.acct) { host.innerHTML = `<div class="tile t-blue lb-cta"><div><div class="eyebrow">Leaderboard minggu ini</div><b>Masuk buat ikut balapan XP</b></div><button class="lime" id="lbIn">Masuk</button></div>`; $('#lbIn').onclick = () => openAccount('daftar'); return; }
  host.innerHTML = `<div class="card lb"><div class="sec-h" style="margin:0 0 8px"><h2>${ico('trophy')}Minggu ini</h2><button class="ghost" id="lbAll">Lihat semua</button></div><div id="lbList" class="mut sm">Memuat…</div></div>`;
  $('#lbAll').onclick = openLeaderboard;
  try {
    await pushSync(true).catch(() => { });
    const r = await api('/leaderboard');
    const top = r.top.slice(0, 5), meIn = r.me && top.some(t => t.username === r.me.username);
    $('#lbList').innerHTML = (top.length ? top.map(t => lbRow(t, r.me && t.username === r.me.username)).join('') : '<div class="empty"><img class="empty-doodle" src="img/aset/kosong-peringkat.svg" width="96" height="72" alt="" decoding="async"><div class="mut sm">Belum ada yang dapet XP minggu ini. Jadi yang pertama!</div></div>')
      + (r.me && !meIn ? (r.me.hidden ? '<div class="mut sm" style="margin-top:8px">Kamu disembunyikan dari leaderboard.</div>' : lbRow({ ...r.me, rank: r.me.rank }, true)) : '');
  } catch (e) { $('#lbList').textContent = e.message; }
}
async function openLeaderboard() {
  openSheet(`<div class="sh-head"><h2>${ico('trophy')}Leaderboard</h2>${closeBtn}</div><div class="mut sm" id="lbWeek">XP minggu ini · reset tiap Senin</div><div id="lbFull" style="margin-top:12px" class="mut sm">Memuat…</div>`);
  try {
    const r = await api('/leaderboard');
    $('#lbWeek').textContent = `XP minggu ${r.week} · reset tiap Senin`;
    $('#lbFull').innerHTML = (r.top.length ? r.top.map(t => lbRow(t, r.me && t.username === r.me.username)).join('') : '<div class="empty"><img class="empty-doodle" src="img/aset/kosong-peringkat.svg" width="96" height="72" alt="" decoding="async"><div class="mut sm">Belum ada peserta minggu ini.</div></div>')
      + (r.me && !r.me.hidden && !r.top.some(t => t.username === r.me.username) ? '<div class="lb-gap">···</div>' + lbRow(r.me, true) : '');
  } catch (e) { $('#lbFull').textContent = e.message; }
}

/* ---------- Sosial: profil & teman membaca ---------- */
// ringkasan profil yang dikirim saat sinkron: hanya judul, bahasa, % baca. Tanpa teks buku.
/* kunci satu buku: judul dinormalkan (lebar huruf, spasi, besar-kecil, ekstensi file); bahasa diabaikan */
const titleKey = t => String(t || '').normalize('NFKC').replace(/\.(txt|epub|pdf)$/i, '').toLowerCase().replace(/[\s\p{P}]+/gu, '');
function profileData() {
  const wk = Date.now() - 7 * 864e5;
  const seen = new Map(); /* satu baris per buku (judul+bahasa sama digabung, persen tertinggi) */
  (db.books || []).filter(b => (b.opened || b.pos > 0) && !/\(contoh\)/i.test(b.title || '')).sort((a, b) => (b.opened || 0) - (a.opened || 0)).forEach(b => {
    const k = titleKey(b.title), pct = typeof pctOf === 'function' ? pctOf(b) : 0, o = seen.get(k);
    if (!o) seen.set(k, { t: String(b.title || '').slice(0, 80), lang: b.lang, pct, at: b.opened || 0 });
    else o.pct = Math.max(o.pct, pct);
  });
  const reading = [...seen.values()].slice(0, 3);
  return { reading, langs: [...new Set((db.books || []).map(b => b.lang).filter(Boolean))].slice(0, 6), kata7: kataBaruMinggu(), streak: typeof streak === 'function' ? streak() : 0, level: (typeof level === "function" ? level(db.xp || 0) : Math.floor((db.xp || 0) / 100) + 1), at: Date.now() };
}
const lalu = t => { if (!t) return ''; const m = Math.round((Date.now() - t) / 6e4); return m < 60 ? `${Math.max(1, m)} mnt lalu` : m < 1440 ? `${Math.round(m / 60)} jam lalu` : `${Math.round(m / 1440)} hari lalu`; };
/* buang bagian judul yang dobel (mis. nama pengarang tertulis dua kali) */
const judulRapi = t => { const seen = new Set(); return String(t || '').split(/(\s[-–—|·]\s)/).reduce((o, p, i, a) => { if (i % 2) return o; const k = p.trim().toLowerCase(); if (seen.has(k)) return o; seen.add(k); return o + (o && a[i - 1] ? a[i - 1] : '') + p; }, ''); };
const bacaBaris = r => `<div class="fr-read"><b class="fr-ttl">${esc(judulRapi(r.t))}</b><div class="fr-meta"><span class="lg">${esc(langName(r.lang))}</span><span class="mut fr-st">${typeof statusPct === 'function' ? statusPct(r.pct).txt : r.pct + '%'}</span></div><div class="bar"><i style="width:${r.pct}%"></i></div></div>`;
const frRow = u => `<button class="fr-row" data-u="${esc(u.username)}"><span class="avatar">${esc(initial(u.nick))}</span><span class="fr-in"><b>${esc(u.nick)}</b> <span class="mut sm">@${esc(u.username)}</span>${u.reading && u.reading[0] ? `<span class="sm">${u.reading[0].pct >= 100 ? 'Tamat baca' : 'Sedang baca'} <b>${esc(u.reading[0].t)}</b> · ${typeof statusPct === 'function' ? statusPct(u.reading[0].pct).txt : u.reading[0].pct + '%'}</span>` : '<span class="mut sm">Belum mulai membaca</span>'}</span></button>`;
const wireRows = root => root.querySelectorAll('[data-u]').forEach(b => b.onclick = () => openProfile(b.dataset.u));
async function homeFriends() {
  const host = $('#frHome'); if (!host || !db.acct) { if (host) host.remove(); return; }
  host.innerHTML = `<div class="card lb"><div class="sec-h" style="margin:0 0 8px"><h2>Teman membaca</h2><button class="ghost" id="frFind">Cari teman</button></div><div id="frList" class="mut sm">Memuat…</div></div>`;
  $('#frFind').onclick = openFriends;
  try {
    const r = await api('/teman');
    $('#frList').innerHTML = r.users.length ? r.users.map(frRow).join('') : `<div class="empty"><img class="empty-doodle" src="img/aset/kosong-teman.svg" width="96" height="72" alt="" decoding="async"><div class="mut sm">Belum mengikuti siapa pun. Cari teman untuk lihat apa yang mereka baca.${db.acct.publik ? '' : ' Profilmu masih privat; ubah di Akun bila ingin ditemukan.'}</div></div>`;
    wireRows($('#frList'));
  } catch (e) { $('#frList').textContent = e.message; }
}
async function openFriends() {
  openSheet(`<div class="sh-head"><h2>Teman</h2>${closeBtn}</div>
    <input id="frQ" type="search" placeholder="Cari nama atau @username" aria-label="Cari teman" autocomplete="off">
    <div id="frRes" style="margin-top:12px"></div><div class="sec-h" style="margin:16px 0 6px"><h2 style="font-size:18px">Yang kamu ikuti</h2></div><div id="frMine" class="mut sm">Memuat…</div>`, 'Teman');
  let tm;
  $('#frQ').oninput = e => { clearTimeout(tm); const q = e.target.value.trim(); tm = setTimeout(async () => {
    if (q.length < 2) { $('#frRes').innerHTML = ''; return; }
    try { const r = await api('/cari?q=' + encodeURIComponent(q)); $('#frRes').innerHTML = r.users.length ? r.users.map(frRow).join('') : '<div class="mut sm">Tidak ada profil publik dengan nama itu.</div>'; wireRows($('#frRes')); } catch (x) { $('#frRes').textContent = x.message; }
  }, 300); };
  try { const r = await api('/teman'); $('#frMine').innerHTML = r.users.length ? r.users.map(frRow).join('') : 'Belum ada.'; wireRows($('#frMine')); } catch (e) { $('#frMine').textContent = e.message; }
}
/* ---------- Rak buku di Profil (#972, tahap 1: lokal saja) ----------
   db.rakTema (nama tema), db.rak = { urut, susun:[idBuku] }. Data lama tanpa kolom = bawaan; tidak ikut sinkron. */
const RAK_TEMA = ['Kayu hangat', 'Plum Noir', 'Biru Es', 'Polos'];
const RAK_URUT = [['terakhir', 'Terakhir dibaca'], ['az', 'Judul A–Z'], ['bahasa', 'Bahasa'], ['susun', 'Susunan sendiri']];
const RAK_MAX = 12;
let rakSemua = false, rakAtur = false; /* panel 'Atur rak' default tertutup */
function rakState() { /* migrasi aman: nilai rusak/lama jadi bawaan */
  if (!RAK_TEMA.includes(db.rakTema)) db.rakTema = 'Plum Noir';
  if (!db.rak || typeof db.rak !== 'object' || Array.isArray(db.rak)) db.rak = {};
  if (!RAK_URUT.some(u => u[0] === db.rak.urut)) db.rak.urut = 'terakhir';
  const ids = new Set((db.books || []).map(b => b.id));
  db.rak.susun = (Array.isArray(db.rak.susun) ? db.rak.susun : []).filter((id, i, a) => ids.has(id) && a.indexOf(id) === i); /* buku dihapus → ikut dibuang */
  return db.rak;
}
function rakList() {
  const r = rakState(), L = (db.books || []).slice();
  if (r.urut === 'az') L.sort((a, b) => String(a.title).localeCompare(String(b.title), 'id'));
  else if (r.urut === 'bahasa') L.sort((a, b) => String(a.lang).localeCompare(String(b.lang)) || (b.opened || 0) - (a.opened || 0));
  else if (r.urut === 'susun') { const ix = id => { const i = r.susun.indexOf(id); return i < 0 ? 1e6 : i; }; L.sort((a, b) => ix(a.id) - ix(b.id) || (b.opened || 0) - (a.opened || 0)); }
  else L.sort((a, b) => (b.opened || 0) - (a.opened || 0));
  return L;
}
function rakHtml() {
  const r = rakState(), L = rakList(), tm = ['kayu', 'plum', 'es', 'polos'][RAK_TEMA.indexOf(db.rakTema)];
  const head = `<div class="sec-h" style="margin:16px 0 8px"><h2 style="font-size:18px">Rak</h2><span class="mut sm">${L.length} buku</span></div>`;
  if (!L.length) return `<div id="rakBox">${head}<div class="rk-empty"><b>Rak masih kosong</b><span class="mut sm">Buku yang kamu tambah akan berdiri di sini sebagai sampul.</span><button class="pri" id="rkAdd">Tambah cerita pertamamu</button></div></div>`;
  const show = rakSemua ? L : L.slice(0, RAK_MAX);
  const pp = b => (b.opened || b.pos > 0 || b.pct >= 100) ? pctOf(b) : 0; /* belum pernah dibuka = 0%, bukan 1% */
  const grp = [['Sedang dibaca', b => pp(b) > 0 && pp(b) < 100], ['Tamat', b => pp(b) >= 100], ['Belum mulai', b => pp(b) <= 0]]; /* tiap buku hanya di satu rak */
  const bk = b => { const p = pp(b), t = splitTitle(b.title).main; return `<button class="rk-bk" data-rb="${esc(b.id)}" aria-label="${esc(t)}, ${p >= 100 ? 'Tamat' : p + '%'}">${cover(b)}${p >= 100 ? `<span class="rk-tag" role="img" aria-label="Tamat">${ico('check')}</span>` : ''}<span class="rk-t">${esc(t)}</span><span class="rk-p">${p > 0 && p < 100 ? p + '%' : esc(LANG_ID[b.lang] || (LANGS[b.lang] || [b.lang || ''])[0])}</span></button>`; }; /* #1672: tamat = lencana centang saja; baris bawah = bahasa */
  const shelves = grp.map(([n, f]) => { const x = show.filter(f); return x.length ? `<div class="rk-shelf"><div class="rk-g">${n}</div><div class="rk-row${x.length < 3 ? ' rk-few n' + x.length : ''}">${x.map(bk).join('')}</div><div class="rk-board"></div></div>` : ''; }).join('');
  const susun = r.urut === 'susun' ? `<div class="eyebrow" style="margin:12px 0 4px">Atur urutan</div>${L.map((b, i) => { const t = esc(splitTitle(b.title).main); return `<div class="rk-up"><span class="rk-n">${i + 1}</span><span class="rk-ut">${t}</span><button class="sec" data-rn="${esc(b.id)}" data-d="-1" ${i ? '' : 'disabled'} aria-label="Naikkan ${t}">Naik</button><button class="sec" data-rn="${esc(b.id)}" data-d="1" ${i < L.length - 1 ? '' : 'disabled'} aria-label="Turunkan ${t}">Turun</button></div>`; }).join('')}` : '';
  return `<div id="rakBox">${head}
    <button class="rk-atur" id="rkAtur" aria-expanded="${rakAtur}" aria-controls="rkOpts">${ico('sliders')}<span>Atur rak</span></button>
    <div id="rkOpts" class="rk-opts${rakAtur ? '' : ' hide'}">
      <div class="rk-chips" role="group" aria-label="Tema rak">${RAK_TEMA.map(t => `<button class="rk-chip${t === db.rakTema ? ' on' : ''}" data-rt="${esc(t)}" aria-pressed="${t === db.rakTema}">${t === db.rakTema ? '✓ ' : ''}${t}</button>`).join('')}</div>
      <div class="rk-chips" role="group" aria-label="Urutan rak">${RAK_URUT.map(([k, n]) => `<button class="rk-chip${k === r.urut ? ' on' : ''}" data-ru="${k}" aria-pressed="${k === r.urut}">${n}</button>`).join('')}</div>
    </div>
    <div class="rk-wrap rk-${tm}">${shelves}</div>
    ${L.length > RAK_MAX ? `<button class="sec rk-more" id="rkMore">${rakSemua ? 'Tampilkan lebih sedikit' : `Lihat semua (${L.length})`}</button>` : ''}${susun}</div>`;
}
function wireRak() {
  const box = $('#rakBox'); if (!box) return;
  const redo = () => { const y = $('#sheet').scrollTop; box.outerHTML = rakHtml(); wireRak(); $('#sheet').scrollTop = y; };
  const at = $('#rkAtur'); if (at) at.onclick = () => { rakAtur = !rakAtur; at.setAttribute('aria-expanded', rakAtur); $('#rkOpts').classList.toggle('hide', !rakAtur); };
  box.querySelectorAll('[data-rt]').forEach(b => b.onclick = () => { db.rakTema = b.dataset.rt; save(); redo(); });
  box.querySelectorAll('[data-ru]').forEach(b => b.onclick = () => { const r = rakState(); if (b.dataset.ru === 'susun' && r.urut !== 'susun') r.susun = rakList().map(x => x.id); r.urut = b.dataset.ru; save(); redo(); });
  box.querySelectorAll('[data-rn]').forEach(b => b.onclick = () => { const r = rakState(), a = rakList().map(x => x.id), i = a.indexOf(b.dataset.rn), j = i + (+b.dataset.d); if (i < 0 || j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; r.susun = a; save(); redo(); });
  box.querySelectorAll('[data-rb]').forEach(b => b.onclick = () => { db.cur = b.dataset.rb; save(); closeSheet(); setTab('baca'); });
  const m = $('#rkMore'); if (m) m.onclick = () => { rakSemua = !rakSemua; redo(); };
  const ad = $('#rkAdd'); if (ad) ad.onclick = () => { closeSheet(); setTab('rak'); };
}
async function openProfile(username) {
  openSheet(`<div class="sh-head"><h2>Profil</h2>${closeBtn}</div><div id="pfBody" class="mut sm">Memuat…</div>`, 'Profil');
  try {
    const p = await api('/u/' + encodeURIComponent(username));
    if (!p.self && db.acct && p.username === db.acct.username) p.self = true; /* profil sendiri selalu pakai angka lokal */
    if (p.self) { p.streak = streak(); p.level = level(db.xp); } /* satu sumber: sama dengan Home */
    if (p.self) p.kata7 = kataBaruMinggu(); /* dari kata tersimpan lokal, bukan data sinkron lama */
    if (p.self) p.reading = rakList().map(b => ({ t: b.title, lang: b.lang, pct: pctOf(b) })).filter(r => r.pct > 0); /* sumber sama dengan rak: tak pernah bertentangan */
    const zero = !(+p.kata7 > 0);
    const rdMap = new Map(); /* satu entri per judul+bahasa, progres terbesar (data asli tak diubah) */
    (p.reading || []).forEach(r => { const k = titleKey(r.t), o = rdMap.get(k); if (!o || r.pct > o.pct) rdMap.set(k, r); });
    const rd = [...rdMap.values()], rdNow = rd.filter(r => r.pct < 100), rdDone = rd.filter(r => r.pct >= 100); /* 100 = Tamat, sama seperti kartu Home */
    $('#pfBody').innerHTML = `<div class="acct-card"><div class="avatar big">${esc(initial(p.nick))}</div><div><b>${esc(p.nick)}</b>${p.premium ? ' <span class="prem-badge">★ Premium</span>' : ''}<div class="mut sm">@${esc(p.username)} · Level ${p.self ? level(db.xp) : p.level}${p.self ? (p.publik ? ' · publik' : ' · privat') : ''}</div>${p.self ? `<div class="mut sm">${countedVocab(null).length || !rdDone.length ? `${countedVocab(null).length} kata tersimpan` : `<button type="button" class="pf-first" id="pfFirst">Simpan kata pertamamu</button>`}${rdDone.length ? ` · ${rdDone.length} buku tamat` : ''}</div>` : ''}</div></div>
      <div class="fr-stats"><div><b>${p.streak}</b><span>hari berturut</span></div>${zero || (p.self && +p.kata7 === countedVocab(null).length) ? '' : `<div title="Total kata yang kamu simpan dalam 7 hari terakhir, bukan hanya sesi ini" aria-label="${p.kata7} kata disimpan 7 hari. Total kata yang kamu simpan dalam 7 hari terakhir, bukan hanya sesi ini" role="group"><b>${p.kata7}</b><span><i class="nw">kata baru</i> <i class="nw">7 hari</i></span></div>`}<div><b>${p.pengikut}</b><span>pengikut</span></div><div><b>${p.mengikuti}</b><span>mengikuti</span></div></div>
      ${zero && !(rdDone.length && !rdNow.length) ? `<div class="mut sm" style="margin-top:10px">${NUDGE_TXT}</div>` : ''}
      ${p.self ? '' : `<div class="eyebrow" style="margin:14px 0 6px">Sedang dibaca</div>${rdNow.length ? rdNow.map(bacaBaris).join('') : `<div class="mut sm">${rdDone.length ? 'Sudah selesai semua.' : 'Belum ada buku yang dibuka.'}</div>`}`}
      ${rdDone.length && !p.self ? `<div class="eyebrow" style="margin:14px 0 6px">Tamat</div>${rdDone.map(bacaBaris).join('')}` : ''}
      ${p.self ? `<div class="sec-h" style="margin:16px 0 8px"><h2 style="font-size:18px">Lencana</h2><span class="mut sm">${BADGES.filter(b => badgeShown(b[0])).length}/${BADGES.length} didapat</span></div>
      ${(() => { const NG = { kepo1: 'kata', kolektor: 'kata', koleksi50: 'kata', koleksi100: 'kata', fire3: 'streak', fire7: 'streak', berani: 'ngomong', perfect: 'sempurna', boss: 'boss', otak: 'otak' }, seenG = {}; /* tangga sama: hanya lencana berikutnya yang belum didapat */ const near = BADGES.map(([id, em, name]) => ({ id, em, name, g: NG[id] || id, pr: badgeShown(id) ? null : badgeProgress(id) })).filter(x => { if (!x.pr || seenG[x.g]) return false; seenG[x.g] = 1; return x.pr.now > 0 && x.pr.now * 2 >= x.pr.need; }).sort((x, y) => y.pr.now / y.pr.need - x.pr.now / x.pr.need).slice(0, 3); return near.length ? `<div class="eyebrow" style="margin:0 0 6px">Hampir tercapai</div><div class="near-list">${near.map(x => `<div class="near-row" role="button" tabindex="0" data-how="${esc(BADGE_HOW[x.id] || x.name)}"><span class="em">${ico(x.em)}</span><div class="nb"><b>${x.id === 'lv5' ? 'Lencana ' : ''}${x.name}</b><div class="bar"><i style="width:${Math.round(x.pr.now / x.pr.need * 100)}%"></i></div></div><span class="np">${x.id === 'lv5' ? `${x.pr.need - x.pr.now} XP lagi` : `${NG[x.id] === 'streak' ? 'Streak ' : ''}${x.pr.now}/${x.pr.need}`}</span></div>`).join('')}</div>` : ''; })()}
      ${(() => { const card = want => BADGES.map(([id, em, name, desc], i) => { const on = badgeShown(id); if (on !== want) return ''; if (on) return `<li class="bg-li" title="${esc(desc)}">${BADGE_STAMP[id] ? `<img src="img/aset/stempel-${BADGE_STAMP[id]}.svg" alt="" width="28" height="28" decoding="async">` : ico(em)}<span>${name}</span></li>`; const pr = on ? null : badgeProgress(id), how = BADGE_HOW[id] || desc, multi = pr && pr.need > 1; return `<div class="badge ${['t-lime', 't-lav', 't-pink', 't-sun', 't-mint', 't-coral', 't-blue', 't-cream', 't-lav', 't-lime'][i % 10]}${on ? '' : ' off'}" ${on ? '' : `role="button" tabindex="0" data-how="${esc(how)}"`} title="${esc(on ? desc : 'Terkunci: ' + how)}" aria-label="${esc('Lencana ' + name + ', ' + (on ? 'Sudah dapat' : 'Belum didapat'))}">${on ? `<span class="bst on" aria-hidden="true">${ico('check')}</span>` : ''}<span class="em">${on && BADGE_STAMP[id] ? `<img class="em-stamp" src="img/aset/stempel-${BADGE_STAMP[id]}.svg" alt="" width="40" height="40" decoding="async">` : ico(em)}</span><b>${name}</b><span class="d">${on ? desc : `${ico('lock', 'lk')} ${multi ? desc : how}`}</span>${on ? `<span class="got">${ico('check', 'ck')} Didapat</span>` : ''}${multi ? `<span class="bp">${id === 'lv5' ? `${pr.need - pr.now} XP lagi` : `${/^fire/.test(id) ? 'Streak ' : ''}${pr.now}/${pr.need}`}</span><div class="bar"><i style="width:${Math.round(pr.now / pr.need * 100)}%"></i></div>` : ''}</div>`; }).join(''), got = card(true), lock = card(false), nLock = BADGES.filter(b => !badgeShown(b[0])).length; return (got ? `<ul class="bg-got" aria-label="Lencana yang sudah didapat">${got}</ul>` : '') + (lock ? `<details class="all-badges"${got ? ' style="margin-top:8px"' : ''}><summary>Belum didapat (${nLock})</summary><div class="bgrid">${lock}</div></details>` : ''); })()}` : ''}
      ${p.self ? rakHtml() : ''}
      ${p.aktif && !p.self ? `<div class="mut sm" style="margin-top:8px">Aktif ${lalu(p.aktif)}</div>` : ''}
      ${p.self ? '' : `<div class="row" style="margin-top:14px"><button class="${p.diikuti ? 'sec' : 'pri'}" id="pfFol">${p.diikuti ? 'Berhenti ikuti' : 'Ikuti'}</button></div>`}`;
    if (p.self) wireRak();
    const pff = $('#pfFirst'); if (pff) pff.onclick = () => { const bk = (db.books || []).find(x => x && x.id === db.cur) || rakList()[0]; if (bk) db.cur = bk.id; save(); setTab('baca'); };
    if (p.self) $$('#pfBody .badge.off, #pfBody .near-row').forEach(b => { const go = () => toast('🔒 ' + b.querySelector('b').textContent + ': ' + b.dataset.how, 4200); b.onclick = go; b.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } }; });
    const f = $('#pfFol'); if (f) f.onclick = async () => { f.disabled = true; try { await api('/ikuti/' + encodeURIComponent(p.username), { method: p.diikuti ? 'DELETE' : 'POST' }); toast(p.diikuti ? `Berhenti mengikuti ${p.nick}.` : `Kamu mengikuti ${p.nick}.`); openProfile(p.username); if ($('#frHome')) homeFriends(); } catch (e) { toast(e.message); f.disabled = false; } };
  } catch (e) { $('#pfBody').textContent = e.message; }
}

/* ---------- FYP: status & berbagi bahan bacaan ---------- */
let fypCache = null;
const fypRow = p => `<div class="fyp-p" data-pid="${p.id}">
  <button class="fyp-who" data-u="${esc(p.username)}"><span class="avatar">${esc(initial(p.nick))}</span><span class="fr-in"><b>${esc(p.nick)}</b><span class="mut sm">@${esc(p.username)} · ${lalu(p.at)}${p.diikuti ? ' · teman' : ''}</span></span></button>
  <div class="fyp-t">${esc(p.text)}</div>
  ${p.book ? `<div class="fyp-b">${ico('book')}<span>${esc(p.book)}${p.lang ? ' · ' + esc(langName(p.lang)) : ''}</span>${p.share ? `<button class="sec" data-share="${esc(p.share)}">Baca juga</button>` : ''}</div>` : ''}
  <div class="fyp-a"><button class="ghost fyp-like${p.akuSuka ? ' on' : ''}" data-like="${p.id}" aria-pressed="${p.akuSuka}">${p.akuSuka ? '♥' : '♡'} ${p.suka || ''}</button>${p.milikku ? `<button class="ghost" data-del="${p.id}">Hapus</button>` : `<button class="ghost" data-lapor="${p.id}">Laporkan</button><button class="ghost" data-blok="${esc(p.username)}">Blokir</button>`}</div></div>`;
function wireFyp(root) {
  wireRows(root);
  root.querySelectorAll('[data-share]').forEach(b => b.onclick = () => { history.replaceState(null, '', location.pathname + '?share=' + encodeURIComponent(b.dataset.share)); openSharedFromUrl(); });
  root.querySelectorAll('[data-like]').forEach(b => b.onclick = async () => {
    try { const r = await api(`/posts/${b.dataset.like}/suka`, { method: 'POST' }); const n = (parseInt(b.textContent.replace(/\D/g, '')) || 0) + (r.suka ? 1 : -1); b.classList.toggle('on', r.suka); b.setAttribute('aria-pressed', r.suka); b.textContent = (r.suka ? '♥ ' : '♡ ') + (n > 0 ? n : ''); } catch (e) { toast(e.message); }
  });
  root.querySelectorAll('[data-lapor]').forEach(b => b.onclick = async () => {
    if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Laporkan status ini?'; return; }
    try { await api('/posts/' + b.dataset.lapor + '/lapor', { method: 'POST', body: { alasan: 'tidak pantas' } }); b.closest('.fyp-p').remove(); toast('Makasih. Status ini disembunyikan dan akan kami tinjau.'); } catch (e) { toast(e.message); }
  });
  root.querySelectorAll('[data-blok]').forEach(b => b.onclick = async () => {
    if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Blokir @' + b.dataset.blok + '?'; return; }
    try { await api('/blokir/' + encodeURIComponent(b.dataset.blok), { method: 'POST' }); root.querySelectorAll('.fyp-p').forEach(x => { if (x.querySelector('[data-blok="' + b.dataset.blok + '"]')) x.remove(); }); toast('Diblokir. Statusnya tidak muncul lagi.'); } catch (e) { toast(e.message); }
  });
  root.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Yakin hapus?'; return; }
    try { await api('/posts/' + b.dataset.del, { method: 'DELETE' }); b.closest('.fyp-p').remove(); toast('Status dihapus.'); } catch (e) { toast(e.message); }
  });
}
async function homeFyp() {
  const host = $('#fypHome'); if (!host || !db.acct) { if (host) host.remove(); return; }
  const opsi = (db.books || []).slice().sort((a, b) => (b.opened || 0) - (a.opened || 0)).slice(0, 12).map(b => `<option value="${esc(b.id)}">${esc(b.title)}</option>`).join('');
  host.innerHTML = `<div class="card lb"><div class="sec-h" style="margin:0 0 8px"><h2>Untuk kamu</h2></div>
    <div class="fyp-new"><textarea id="fypT" rows="2" maxlength="500" placeholder="Lagi baca apa? Bagikan kalimat atau kata favoritmu."></textarea>
      <div class="row" style="gap:8px;flex-wrap:wrap"><select id="fypB" aria-label="Lampirkan buku"><option value="">Tanpa buku</option>${opsi}</select>
      <label class="row sm" style="gap:6px;align-items:center"><input type="checkbox" id="fypS" style="width:auto"> Bagikan isinya</label>
      <button class="pri" id="fypGo">Kirim</button></div>
      <div class="mut sm" id="fypNote" hidden>Bagikan isi buku hanya bila milikmu sendiri atau bebas hak cipta (domain publik).</div></div>
    <div id="fypList" class="mut sm" style="margin-top:10px">Memuat…</div></div>`;
  if ($('#fypAll')) $('#fypAll').onclick = openFyp;
  $('#fypS').onchange = e => { $('#fypNote').hidden = !e.target.checked; };
  $('#fypGo').onclick = async () => {
    const t = $('#fypT').value.trim(); if (!t) return toast('Tulis statusnya dulu.');
    const b = db.books.find(x => x.id === $('#fypB').value), btn = $('#fypGo'); btn.disabled = true;
    try {
      let share = null;
      if (b && $('#fypS').checked) { const paras = (await getText(b.id) || []).filter(p => !imgOf(p)); const r = await api('/share', { method: 'POST', body: { title: b.title, lang: b.lang, paras } }); share = r.id; }
      await api('/posts', { method: 'POST', body: { text: t, book: b ? b.title : null, lang: b ? b.lang : null, share } });
      toast('Status terkirim.'); homeFyp();
    } catch (e) { toast(e.message); btn.disabled = false; }
  };
  try {
    fypCache = await api('/fyp');
    $('#fypList').innerHTML = fypCache.posts.length ? fypCache.posts.map(fypRow).join('') : '<div class="mut sm">Belum ada status. Jadi yang pertama.</div>';
    $('#fypList').classList.remove('mut', 'sm'); wireFyp($('#fypList'));
  } catch (e) { if (/tidak ditemukan|not found/i.test(e.message)) host.remove(); else $('#fypList').textContent = e.message; }
}
async function openFyp() {
  openSheet(`<div class="sh-head"><h2>Untuk kamu</h2>${closeBtn}</div><div id="fypFull" class="mut sm">Memuat…</div>`, 'Untuk kamu');
  let lagi = null;
  const muat = async () => {
    const r = await api('/fyp' + (lagi ? '?before=' + lagi : ''));
    const box = $('#fypFull'); if (!box) return;
    if (!lagi) box.innerHTML = '';
    box.classList.remove('mut', 'sm');
    box.insertAdjacentHTML('beforeend', r.posts.map(fypRow).join('') || '<div class="mut sm">Belum ada status.</div>');
    lagi = r.lagi; wireFyp(box);
    const old = $('#fypMore'); if (old) old.remove();
    if (lagi) { box.insertAdjacentHTML('afterend', '<button class="ghost" id="fypMore" style="width:100%;margin-top:10px">Muat lagi</button>'); $('#fypMore').onclick = () => muat().catch(e => toast(e.message)); }
  };
  try { await muat(); } catch (e) { $('#fypFull').textContent = e.message; }
}

/* ---------- Bagikan cerita ---------- */
async function shareBook(id) {
  const b = db.books.find(x => x.id === id); if (!b) return;
  if (!API) return toast('Server akun belum aktif. Coba lagi nanti ya.');
  if (!db.acct) { toast('Masuk dulu untuk membagikan cerita ya.'); return openAccount('daftar'); }
  openSheet(`<div class="sh-head"><h2>Bagikan cerita</h2>${closeBtn}</div>
    <div class="note">${ico('alert')}<div>Bagikan hanya cerita <b>milikmu sendiri</b> atau yang <b>bebas hak cipta</b> (domain publik). Link ini pribadi: hanya yang kamu kirimi link yang bisa buka.</div></div>
    <div class="vitem">${cover(b)}<div class="inf"><div class="w1">${esc(b.title)}</div><div class="s1">${langName(b.lang)}</div></div></div>
    <div class="row"><button class="pri" id="shGo">${ico('link')}Buat tautan</button></div><div id="shOut"></div>`);
  $('#shGo').onclick = async () => {
    const bt = $('#shGo'); bt.disabled = true; bt.textContent = 'Lagi upload…';
    try {
      const paras = (await getText(b.id) || []).filter(p => !imgOf(p));
      const r = await api('/share', { method: 'POST', body: { title: b.title, lang: b.lang, paras } });
      const link = location.origin + location.pathname + '?share=' + r.id;
      bt.remove();
      $('#shOut').innerHTML = `<div class="share-link"><input id="shLink" readonly value="${esc(link)}"><button class="lime" id="shCopy">Salin</button></div>
        ${navigator.share ? '<div class="row"><button class="pri" id="shNative">' + ico('send') + 'Kirim ke teman</button></div>' : ''}<div class="mut sm" style="margin-top:8px">Kode: <b>${r.id}</b></div>`;
      $('#shCopy').onclick = async () => { try { await navigator.clipboard.writeText(link); } catch (e) { $('#shLink').select(); document.execCommand('copy'); } toast('Link disalin'); };
      if ($('#shNative')) $('#shNative').onclick = () => navigator.share({ title: b.title, text: `Baca "${b.title}" bareng aku di KEEPO`, url: link }).catch(() => { });
      award(5); sfx('ding');
    } catch (e) { toast(e.message, 5000); bt.disabled = false; bt.innerHTML = ico('link') + 'Buat tautan'; }
  };
}
async function openSharedFromUrl() {
  const id = new URLSearchParams(location.search).get('share'); if (!id) return;
  const u = new URL(location.href); u.searchParams.delete('share'); history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
  openSheet(`<div class="sh-head"><h2>Cerita dari teman</h2>${closeBtn}</div><div id="shIn" class="mut sm">Membuka link…</div>`);
  try {
    const s = await api('/share/' + encodeURIComponent(id));
    const exists = db.books.find(b => b.shareId === s.id);
    $('#shIn').outerHTML = `<div class="hello-sub">${spot('wow')}<div><b>${esc(s.by)}</b> ngajak kamu baca:</div></div>
      <div class="vitem">${cover({ title: s.title })}<div class="inf"><div class="w1">${esc(s.title)}</div><div class="s1">${langName(s.lang)} · ${s.paras.length} paragraf</div></div></div>
      <div class="row"><button class="pri" id="shAdd">${exists ? 'Buka cerita' : ico('plus') + 'Tambah ke koleksi'}</button></div>
      <div class="row"><button class="ghost" id="shRep">${ico('flag')}Laporkan buku ini</button></div>`;
    $('#shRep').onclick = () => { closeSheet(); setTimeout(() => openFeedback({ kind: 'takedown', text: `Laporan buku "${s.title}" (kode link: ${s.id}). Alasan: ` }), 50); };
    $('#shAdd').onclick = async () => {
      closeSheet();
      if (exists) { db.cur = exists.id; save(); return setTab('baca'); }
      await addBook(s.title, s.paras, s.lang);
      const nb = book(); if (nb) { nb.shareId = s.id; nb.sharedBy = s.by; save(); }
    };
  } catch (e) { $('#shIn').textContent = e.message; }
}

/* ---------- Yang baru (diisi otomatis saat update live, file whatsnew.json) ---------- */
async function homeWhatsNew() {
  const host = $('#wnHome'); if (!host) return;
  let L = [];
  try { L = await (await fetch('whatsnew.json?t=' + Date.now(), { cache: 'no-store' })).json(); } catch (e) { host.innerHTML = '<div class="mut sm">Kabar baru belum bisa dimuat. Coba lagi nanti.</div>'; return; }
  if (!Array.isArray(L) || !L.length) { host.innerHTML = '<div class="mut sm">Belum ada kabar baru.</div>'; return; }
  let seen = 0; try { seen = +localStorage.getItem('kepo.wnSeen') || 0; } catch (e) {}
  const baru = L.filter(x => x.n > seen).length;
  const row = x => `<li><b>${esc(x.judul)}</b>${x.poin ? `<div class="mut sm">${esc(x.poin)}</div>` : ''}</li>`;
  host.innerHTML = `<div class="card wn"><div class="sec-h" style="margin:0 0 8px"><h2>${ico('sparkle')}Yang baru${baru ? ` <span class="wn-dot">${baru}</span>` : ''}</h2>${L.length > 3 ? '<button class="ghost" id="wnAll">Lihat semua</button>' : ''}</div><ul class="wn-l">${L.slice(0, 3).map(row).join('')}</ul></div>`;
  const all = $('#wnAll'); if (all) all.onclick = () => { host.querySelector('.wn-l').innerHTML = L.slice(0, 20).map(row).join(''); all.remove(); };
  try { localStorage.setItem('kepo.wnSeen', String(Math.max(...L.map(x => x.n)))); } catch (e) {}
}

function openWhatsNew() {
  openSheet(`<div class="sh-head"><h2>Yang baru</h2>${closeBtn}</div><div id="wnHome" class="mut sm">Memuat…</div>`, 'Yang baru');
  homeWhatsNew();
}

/* ---------- pasang ke UI yang ada ---------- */
// Tab Sosial: FYP (status & bahan bacaan), teman, profil
let sosSeg = 'fyp';
function viewSosial() {
  const V = $('#view');
  if (!API) { V.innerHTML = emptyState('curious', 'Sosial belum aktif', 'Server akun belum tersambung. Coba lagi nanti.'); return; }
  if (!db.acct) { V.innerHTML = emptyState('sad', 'Baca bareng teman', 'Masuk untuk lihat apa yang dibaca orang lain, bagikan status, dan bahan bacaan.', 'Masuk', "openAccount('daftar')"); return; }
  const seg = (k, l) => `<button data-sg="${k}" class="${sosSeg === k ? 'on' : ''}">${l}</button>`;
  V.innerHTML = `<div class="sec-h"><h2>Sosial</h2><button class="ghost" id="sosMe">Profilku</button></div>
    <div class="seg" id="sosSeg" style="margin-bottom:12px">${seg('fyp', 'Untuk kamu')}${seg('teman', 'Teman')}${seg('rank', 'Peringkat')}</div>
    <div id="${sosSeg === 'fyp' ? 'fypHome' : sosSeg === 'rank' ? 'lbHome' : 'frHome'}"></div>`;
  $$('#sosSeg button').forEach(b => b.onclick = () => { sosSeg = b.dataset.sg; viewSosial(); });
  $('#sosMe').onclick = () => openProfile(db.acct.username);
  if (sosSeg === 'fyp') homeFyp(); else if (sosSeg === 'rank') homeLeaderboard(); else homeFriends();
}
const _setTab = setTab;
setTab = function (t) {
  _setTab(t);
  renderAcct();
  if (t === 'rak') {
    if (API) $$('.bk[data-open]').forEach(el => { const b = document.createElement('button'); b.className = 'shr'; b.setAttribute('aria-label', 'Bagikan cerita'); b.title = 'Bagikan cerita'; b.textContent = '↗'; b.onclick = e => { e.stopPropagation(); shareBook(el.dataset.open); }; (el.querySelector('.bk-act') || el).appendChild(b); });
  }
};
// tombol bagikan juga di mode baca (setelah menu atas digambar)
const _viewBaca = viewBaca;
viewBaca = async function () {
  await _viewBaca();
  const bar = $('.rbar'), b = book();
  if (API && bar && b && !$('#rShare')) { const x = document.createElement('button'); x.className = 'icon rrt'; x.id = 'rShare'; x.hidden = true; /* pindah ke menu Lainnya (30 Nov) */ x.type = 'button'; x.title = 'Bagikan cerita'; x.setAttribute('aria-label', 'Bagikan cerita'); x.innerHTML = '<span class="rrti" aria-hidden="true">↗</span><span class="rrtl">Bagikan</span>'; x.onclick = () => shareBook(b.id); bar.insertBefore(x, bar.querySelector('#set')); }
};
setTab(db.tab || 'rak');
openSharedFromUrl();
if (db.acct) runSync({ profile: true }).catch(() => { });
/* ---------- Hitungan anonim (1x/hari): tanpa ID, tanpa IP; hanya tanggal hari ini, tanggal pertama buka, sumber link ---------- */
(function hitungHarian() {
  try {
    if (navigator.webdriver || /[?&](test|api)/.test(location.search) || localStorage.getItem('kepo.api')) return;
    const t = new Date(), pad = n => String(n).padStart(2, '0'), day = t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
    const ref = new URLSearchParams(location.search).get('ref');
    let first = localStorage.getItem('kepo.first');
    if (!first) { first = day; localStorage.setItem('kepo.first', day); localStorage.setItem('kepo.t0', String(Date.now())); if (ref) localStorage.setItem('kepo.src', ref); } /* #1440: t0 = jam buka pertama, hanya di perangkat */
    if (localStorage.getItem('kepo.hitDay') === day) return;
    const data = JSON.stringify({ day, first, src: localStorage.getItem('kepo.src') || '' });
    const ok = navigator.sendBeacon && navigator.sendBeacon(API_PROD + '/hitung', new Blob([data], { type: 'text/plain' }));
    if (!ok) fetch(API_PROD + '/hitung', { method: 'POST', body: data, keepalive: true }).catch(() => { });
    localStorage.setItem('kepo.hitDay', day);
  } catch (e) { }
})();
/* Penanda aktivasi anonim: 'baca' (halaman pertama dibaca) & 'kata' (ketukan kata pertama), sekali per perangkat. Tanpa ID/IP/teks. Gagal kirim = diam. */
window.kepoMark = function (m) {
  try {
    if (m === 'lanjut_baca') { /* #1379: hitung klik kartu 'Lanjut dari halaman' di perangkat (angka saja); /hitung server belum punya kolom ini, jadi tidak dikirim agar hitungan buka tak membengkak */
      localStorage.setItem('kepo.m.lanjut_baca', String((+localStorage.getItem('kepo.m.lanjut_baca') || 0) + 1)); return;
    }
    if (m === 'hsk_filter' || m === 'hsk_ulang') { /* #1511: hitung pemakaian filter level HSK di perangkat (angka saja). /hitung server belum punya kolom ini, jadi belum dikirim; butuh tambahan di Worker api/ (diminta terpisah) */
      localStorage.setItem('kepo.m.' + m, String((+localStorage.getItem('kepo.m.' + m) || 0) + 1)); return;
    }
    if ((m !== 'baca' && m !== 'kata') || localStorage.getItem('kepo.m.' + m)) return;
    if (navigator.webdriver || /[?&](test|api)/.test(location.search) || localStorage.getItem('kepo.api')) return;
    const t = new Date(), pad = n => String(n).padStart(2, '0'), day = t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
    const first = localStorage.getItem('kepo.first') || day, other = m === 'baca' ? 'kata' : 'baca', od = localStorage.getItem('kepo.m.' + other);
    const akt = !!od && od === first && day === first; /* penanda kedua selesai di hari pertama = aktivasi */
    /* #1440: jalur & kelompok detik ditaruh di nama sumber (api/ tak diubah): 'sumber-c|i|x[-t1..t5]'. c = cerita contoh, i = impor sendiri, x = belum jelas.
       Detik = dari buka pertama sampai ketukan kata pertama (hanya hari pertama): t1 <30, t2 <60, t3 <120, t4 <300, t5 lebih. Tanpa nama/email/isi buku. */
    let jalur = 'x'; try { const bk = typeof book === 'function' ? book() : null; if (bk) jalur = /\(contoh\)\s*$/i.test(bk.title || '') ? 'c' : 'i'; } catch (e) { }
    let sfx = '-' + jalur;
    if (m === 'kata' && first === day) { const t0 = +localStorage.getItem('kepo.t0') || 0, d = t0 ? (Date.now() - t0) / 1000 : -1; if (d >= 0) sfx += '-t' + (d < 30 ? 1 : d < 60 ? 2 : d < 120 ? 3 : d < 300 ? 4 : 5); }
    if (m === 'kata') sfx += '-g' + (window.kepoGuide || 'n'); /* #1507: pemandu kata pertama: t = diketuk, s = dilewati, n = tak ada pemandu */
    const base = (localStorage.getItem('kepo.src') || 'langsung').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 10) || 'langsung';
    const data = JSON.stringify({ day, first, src: base + sfx, mark: m, akt });
    localStorage.setItem('kepo.m.' + m, day);
    const ok = navigator.sendBeacon && navigator.sendBeacon(API_PROD + '/hitung', new Blob([data], { type: 'text/plain' }));
    if (!ok) fetch(API_PROD + '/hitung', { method: 'POST', body: data, keepalive: true }).catch(() => { });
  } catch (e) { }
};
