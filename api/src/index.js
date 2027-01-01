// Kepo API (Cloudflare Worker + D1): akun, sinkron progres, leaderboard mingguan, bagikan cerita.
const ORIGINS = ['https://rzk-labs.github.io', 'http://127.0.0.1:8771', 'http://localhost:8771'];
const MAX_DATA = 400 * 1024;      // data progres per akun
const MAX_SHARE = 1900 * 1024;    // teks cerita yang dibagikan
const MAX_WEEK_XP = 20000;        // batas wajar XP per minggu (anti-curang sederhana)
const BK_CHUNK = 600 * 1024;      // satu potongan teks buku (gzip+base64) per baris D1
const BK_MAX = 12 * 1024 * 1024;  // maks satu buku di akun (terkompresi)
const BK_USER_MAX = 80 * 1024 * 1024; // maks semua buku satu akun (terkompresi)

const OWNER_USERS = ['chikoisme']; // akun pemilik: Super Premium, AI tanpa batas
const AI_JATAH = 5;               // jatah "Jelaskan kalimat (AI)" gratis per hari per akun/perangkat

import { createRemoteJWKSet, jwtVerify, SignJWT, importPKCS8 } from 'jose';
// Login Apple/Google: app kirim ID token (JWT); server cek tanda tangan, penerbit, audiens (env APPLE_AUD / GOOGLE_AUD, dipisah koma), nonce.
const SSO = {
  apple: { iss: ['https://appleid.apple.com'], jwks: createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys')), aud: 'APPLE_AUD', col: 'apple_sub' },
  google: { iss: ['https://accounts.google.com', 'accounts.google.com'], jwks: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')), aud: 'GOOGLE_AUD', col: 'google_sub' },
};
async function ssoSub(env, provider, idToken, nonce) {
  const c = SSO[provider]; if (!c || typeof idToken !== 'string' || idToken.length > 4096) throw new Error('Penyedia login tidak dikenal.');
  const aud = String(env[c.aud] || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!aud.length) throw new Error('Login ' + provider + ' belum diaktifkan di server.');
  const { payload } = await jwtVerify(idToken, c.jwks, { issuer: c.iss, audience: aud });
  if (!payload.sub) throw new Error('Token tidak valid.');
  if (!nonce) throw new Error('Nonce wajib.');
  // nonce asli dikirim klien; Apple menyimpan SHA-256-nya, Google menyimpan apa adanya
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(nonce))))].map(x => x.toString(16).padStart(2, '0')).join('');
  if (payload.nonce !== nonce && payload.nonce !== h) throw new Error('Token tidak cocok (nonce).');
  return String(payload.sub);
}

// Apple REST: client_secret = JWT ES256 dari kunci Sign in with Apple (secret APPLE_P8, APPLE_KEY_ID, APPLE_TEAM_ID). Dipakai menukar authorizationCode -> refresh_token dan mencabutnya saat akun dihapus.
async function appleSecret(env) {
  if (!env.APPLE_P8 || !env.APPLE_KEY_ID || !env.APPLE_TEAM_ID) return null;
  const key = await importPKCS8(env.APPLE_P8, 'ES256'), now = Math.floor(Date.now() / 1000);
  return new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: env.APPLE_KEY_ID }).setIssuer(env.APPLE_TEAM_ID).setIssuedAt(now).setExpirationTime(now + 600).setAudience('https://appleid.apple.com').setSubject(String(env.APPLE_AUD).split(',')[0].trim()).sign(key);
}
async function appleForm(path, env, extra) {
  const cs = await appleSecret(env); if (!cs) return null;
  const f = new URLSearchParams({ client_id: String(env.APPLE_AUD).split(',')[0].trim(), client_secret: cs, ...extra });
  const r = await fetch('https://appleid.apple.com/auth/' + path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: f });
  return { ok: r.ok, json: await r.json().catch(() => ({})) };
}
const enc = new TextEncoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const rand = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return a; };
const tokenStr = () => [...rand(24)].map(x => x.toString(16).padStart(2, '0')).join('');
const shareId = () => { const al = 'abcdefghjkmnpqrstuvwxyz23456789'; return [...rand(8)].map(x => al[x % al.length]).join(''); };

async function hashPass(pass, saltB64) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const salt = Uint8Array.from(atob(saltB64), c => c.charCodeAt(0));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return b64(bits);
}
function isoWeek(d = new Date()) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear(), w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}
function cors(req) {
  const o = req.headers.get('Origin') || '';
  return { 'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0], 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
}
const json = (req, body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors(req) } });
const err = (req, msg, status = 400) => json(req, { error: msg }, status);

async function authUser(req, env) {
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!t) return null;
  return env.DB.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').bind(t).first();
}
const pub = u => ({ username: u.username, nick: u.nick, xp: u.xp, hidden: !!u.hidden, publik: !!u.social, hideTitles: !!u.hide_titles, premium: !!u.premium || u.username === 'chiko' });
// kartu profil publik: judul buku diganti "Sebuah buku" bila pemilik menyembunyikan judul
function cardOf(x) {
  let pf = {}; try { pf = JSON.parse(x.profile || '{}') || {}; } catch (e) { }
  const reading = (Array.isArray(pf.reading) ? pf.reading : []).slice(0, 3).map(r => ({ t: x.hide_titles ? 'Sebuah buku' : String(r.t || '').slice(0, 80), lang: String(r.lang || '').slice(0, 5), pct: Math.max(0, Math.min(100, +r.pct || 0)), at: +r.at || 0 }));
  return { username: x.username, nick: x.nick, reading, langs: (Array.isArray(pf.langs) ? pf.langs : []).slice(0, 6), kata7: +pf.kata7 || 0, streak: +pf.streak || 0, level: +pf.level || 1, aktif: +pf.at || 0, ai: String(x.username).startsWith('uji_'), premium: !!x.premium };
}
async function body(req) { try { return await req.json(); } catch (e) { return {}; } }
async function newSession(env, uid) { const t = tokenStr(); await env.DB.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)').bind(t, uid, Date.now()).run(); return t; }

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    const url = new URL(req.url), p = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (p === '/' || p === '/health') return json(req, { ok: true, app: 'kepo-api', week: isoWeek() });

      // Link pintar: /unduh?s=<sumber> → catat klik (anonim) lalu arahkan: iPhone/iPad → App Store, lainnya → web app.
      if (p === '/unduh' && req.method === 'GET') {
        const ua = req.headers.get('user-agent') || '';
        const src = String(url.searchParams.get('s') || 'langsung').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) || 'langsung';
        const os = /iphone|ipad|ipod/i.test(ua) ? 'ios' : /android/i.test(ua) ? 'android' : 'lain';
        const bot = !ua || /bot|crawl|spider|slurp|headless|preview|externalhit|bsky|cardyb|python|curl|wget|node-fetch|undici|axios|go-http|java\/|phantom|puppeteer|playwright|lighthouse|facebookexternal|meta-externalagent/i.test(ua);
        if (!bot) { try { await env.DB.prepare('INSERT INTO klik (day, src, os, n) VALUES (?,?,?,1) ON CONFLICT(day, src, os) DO UPDATE SET n = n + 1').bind(new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), src, os).run(); } catch (e) { } }
        const ke = os === 'ios' ? 'https://apps.apple.com/id/app/id6835356338?ct=' + src : 'https://rzk-labs.github.io/baca-bahasa/?ref=' + src;
        return new Response(null, { status: 302, headers: { Location: ke, 'Cache-Control': 'no-store' } });
      }

      // Hitungan anonim: 1 kali/hari per HP, tanpa ID/IP. Isi: hari ini, hari pertama buka, sumber link pertama.
      if (p === '/hitung' && req.method === 'POST') {
        // Saring bot/crawler/pratinjau link: tidak dihitung (balas ok supaya klien diam).
        const ua = req.headers.get('user-agent') || '';
        if (!ua || /bot|crawl|spider|slurp|headless|preview|externalhit|bsky|cardyb|python|curl|wget|node-fetch|undici|axios|go-http|java\/|phantom|puppeteer|playwright|lighthouse/i.test(ua)) return json(req, { ok: true, dilewati: 'bot' });
        const b = await body(req), D = /^\d{4}-\d{2}-\d{2}$/;
        const day = String(b.day || ''), first = String(b.first || ''), src = String(b.src || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) || 'langsung';
        if (!D.test(day) || !D.test(first) || first > day) return json(req, { ok: false }, 400);
        // Penanda aktivasi (sekali per HP): 'baca' / 'kata'; akt = kedua penanda selesai di hari pertama. Tidak menambah hitungan buka.
        if (b.mark === 'baca' || b.mark === 'kata') {
          const cb = b.mark === 'baca' ? 1 : 0, ck = b.mark === 'kata' ? 1 : 0, ca = b.akt === true ? 1 : 0;
          await env.DB.prepare('INSERT INTO hitung (day, first, src, n, baca, kata, akt) VALUES (?,?,?,0,?,?,?) ON CONFLICT(day, first, src) DO UPDATE SET baca = baca + ?, kata = kata + ?, akt = akt + ?').bind(day, first, src, cb, ck, ca, cb, ck, ca).run();
          return json(req, { ok: true });
        }
        await env.DB.prepare('INSERT INTO hitung (day, first, src, n) VALUES (?,?,?,1) ON CONFLICT(day, first, src) DO UPDATE SET n = n + 1').bind(day, first, src).run();
        return json(req, { ok: true });
      }
      if (p === '/hitung' && req.method === 'GET') {
        const r = await env.DB.prepare("SELECT day, SUM(n) total, SUM(CASE WHEN first = day THEN n ELSE 0 END) baru, SUM(CASE WHEN julianday(day) - julianday(first) = 1 THEN n ELSE 0 END) balik_h2, SUM(CASE WHEN julianday(day) - julianday(first) = 7 THEN n ELSE 0 END) balik_h7 FROM hitung WHERE day >= date('now','-30 day') GROUP BY day ORDER BY day DESC").all();
        const s = await env.DB.prepare("SELECT src, SUM(n) baru FROM hitung WHERE first = day GROUP BY src ORDER BY baru DESC").all();
        // Per sumber (menurut hari pertama buka, 30 hari): baru, aktivasi, H2, H7.
        const q = await env.DB.prepare("SELECT src, SUM(CASE WHEN first = day THEN n ELSE 0 END) baru, SUM(akt) aktivasi, SUM(baca) baca, SUM(kata) kata, SUM(CASE WHEN julianday(day) - julianday(first) = 1 THEN n ELSE 0 END) h2, SUM(CASE WHEN julianday(day) - julianday(first) = 7 THEN n ELSE 0 END) h7 FROM hitung WHERE first >= date('now','-30 day') GROUP BY src ORDER BY baru DESC").all();
        let klik = [];
        try { klik = (await env.DB.prepare("SELECT src, os, SUM(n) n FROM klik WHERE day >= date('now','-30 day') GROUP BY src, os ORDER BY n DESC").all()).results; } catch (e) { }
        return json(req, { hari: r.results, sumber_pengguna_baru: s.results, per_sumber: q.results, klik_unduh_30hari: klik });
      }
      if (p === '/signup' && req.method === 'POST') {
        const { username = '', password = '', nick = '' } = await body(req);
        const un = String(username).trim().toLowerCase();
        if (!/^[a-z0-9_]{3,20}$/.test(un)) return err(req, 'Username 3–20 huruf kecil, angka, atau _.');
        if (un.startsWith('uji_')) return err(req, 'Username ini khusus akun uji. Pilih yang lain.');
        if (un === 'chiko') return err(req, 'Username ini sudah dicadangkan.');
        if (String(password).length < 6) return err(req, 'Password minimal 6 karakter.');
        // 'chiko' dicadangkan untuk owner: hanya bisa didaftarkan dengan kunci rahasia BOT_KEY (langkah manual founder)
        const dipesan = un === 'chiko', izinOwner = dipesan && env.BOT_KEY && req.headers.get('X-Bot-Key') === env.BOT_KEY;
        if (dipesan && !izinOwner) return err(req, 'Username ini sudah dicadangkan.');
        const nk = String(nick || un).trim().slice(0, 24) || un;
        if (await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(un).first()) return err(req, 'Username sudah dipakai.', 409);
        const salt = b64(rand(16)), h = await hashPass(String(password), salt), now = Date.now();
        // profil sosial publik secara bawaan (keputusan founder); pengguna bisa ubah ke privat di Akun
        const r = await env.DB.prepare('INSERT INTO users (username, nick, pass_hash, salt, created_at, updated_at, week, social, premium) VALUES (?,?,?,?,?,?,?,1,?)').bind(un, nk, h, salt, now, now, isoWeek(), dipesan ? 1 : 0).run();
        const uid = r.meta.last_row_id;
        return json(req, { token: await newSession(env, uid), user: { username: un, nick: nk, xp: 0, hidden: false, publik: true, hideTitles: false, premium: dipesan }, data: null });
      }
      // Akun uji AI (Tari, Bima, Nadia, Raka, Dina, Sinta, Ilham): dibuat/masuk hanya dengan kunci rahasia BOT_KEY (wrangler secret).
      // Tanpa password (tidak bisa login biasa), publik, label "Uji AI", tidak ikut leaderboard.
      if (p === '/bot/sesi' && req.method === 'POST') {
        if (!env.BOT_KEY || req.headers.get('X-Bot-Key') !== env.BOT_KEY) return err(req, 'Tidak boleh.', 403);
        const nm = String((await body(req)).nama || '').toLowerCase();
        if (!['tari', 'bima', 'nadia', 'raka', 'dina', 'sinta', 'ilham'].includes(nm)) return err(req, 'Nama uji tidak dikenal. Pilih: tari, bima, nadia, raka, dina, sinta, atau ilham.');
        const un = 'uji_' + nm, nk = 'Uji AI · ' + nm[0].toUpperCase() + nm.slice(1), now = Date.now();
        let u = await env.DB.prepare('SELECT * FROM users WHERE username=?').bind(un).first();
        if (!u) {
          const r = await env.DB.prepare('INSERT INTO users (username, nick, pass_hash, salt, created_at, updated_at, week, hidden, social) VALUES (?,?,?,?,?,?,?,1,1)').bind(un, nk, b64(rand(32)), b64(rand(16)), now, now, isoWeek()).run();
          u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(r.meta.last_row_id).first();
        }
        await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run();
        return json(req, { token: await newSession(env, u.id), user: pub(u), data: u.data ? JSON.parse(u.data) : null });
      }
      // Hapus akun permanen (wajib App Store 5.1.1v): semua data milik akun di server
      if (p === '/me' && req.method === 'DELETE') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        if (u.apple_rt) { try { await appleForm('revoke', env, { token: u.apple_rt, token_type_hint: 'refresh_token' }); } catch (e) { } } // cabut izin Apple (wajib 5.1.1(v))
        const id = u.id, q = sql => env.DB.prepare(sql).bind(id);
        await env.DB.batch([
          env.DB.prepare('DELETE FROM post_likes WHERE user_id = ? OR post_id IN (SELECT id FROM posts WHERE user_id = ?)').bind(id, id),
          env.DB.prepare('DELETE FROM follows WHERE follower_id = ? OR followee_id = ?').bind(id, id),
          env.DB.prepare('DELETE FROM blokir WHERE user_id = ? OR target_id = ?').bind(id, id),
          env.DB.prepare('DELETE FROM laporan_post WHERE user_id = ? OR post_id IN (SELECT id FROM posts WHERE user_id = ?)').bind(id, id),
          q('DELETE FROM posts WHERE user_id = ?'),
          q('DELETE FROM shares WHERE user_id = ?'),
          q('DELETE FROM book_chunk WHERE user_id = ?'),
          q('DELETE FROM book_meta WHERE user_id = ?'),
          q('DELETE FROM sessions WHERE user_id = ?'),
          q('DELETE FROM users WHERE id = ?'),
        ]);
        return json(req, { ok: true });
      }
      if (p === '/login' && req.method === 'POST') {
        const { username = '', password = '' } = await body(req);
        const u = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(String(username).trim().toLowerCase()).first();
        if (!u || (await hashPass(String(password), u.salt)) !== u.pass_hash) return err(req, 'Username atau password salah.', 401);
        return json(req, { token: await newSession(env, u.id), user: pub(u), data: u.data ? JSON.parse(u.data) : null });
      }
      // Masuk/daftar dengan Apple atau Google: { provider, idToken, nonce, nick? }
      if (p === '/login/sso' && req.method === 'POST') {
        const b = await body(req);
        let sub; try { sub = await ssoSub(env, b.provider, b.idToken, b.nonce); } catch (e) { return err(req, 'Login ' + (b.provider || '') + ' gagal: ' + (e.code === 'ERR_JWT_EXPIRED' ? 'token kedaluwarsa, coba lagi.' : e.message), 401); }
        const col = SSO[b.provider].col, now = Date.now();
        let u = await env.DB.prepare('SELECT * FROM users WHERE ' + col + ' = ?').bind(sub).first(), baru = false;
        if (!u) {
          const nk = String(b.nick || '').trim().slice(0, 24) || 'Kepoer';
          for (let i = 0; i < 5 && !u; i++) {
            const un = 'kepo_' + [...rand(4)].map(x => x.toString(16).padStart(2, '0')).join('');
            try {
              const r = await env.DB.prepare('INSERT INTO users (username, nick, pass_hash, salt, created_at, updated_at, week, social, ' + col + ') VALUES (?,?,?,?,?,?,?,1,?)').bind(un, nk, b64(rand(32)), b64(rand(16)), now, now, isoWeek(), sub).run();
              u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(r.meta.last_row_id).first(); baru = true;
            } catch (e) { u = await env.DB.prepare('SELECT * FROM users WHERE ' + col + ' = ?').bind(sub).first(); } // username bentrok: ulang; sub sudah ada (balapan): pakai itu
          }
          if (!u) return err(req, 'Gagal membuat akun. Coba lagi.', 500);
        }
        if (b.provider === 'apple' && typeof b.code === 'string' && b.code.length < 2000) { // simpan refresh token Apple untuk dicabut saat hapus akun
          try { const t = await appleForm('token', env, { grant_type: 'authorization_code', code: b.code }); if (t && t.ok && t.json.refresh_token) await env.DB.prepare('UPDATE users SET apple_rt = ? WHERE id = ?').bind(t.json.refresh_token, u.id).run(); } catch (e) { }
        }
        return json(req, { token: await newSession(env, u.id), user: pub(u), data: u.data ? JSON.parse(u.data) : null, baru });
      }
      // Tautkan Apple/Google ke akun username yang sedang masuk
      if (p === '/me/tautkan' && req.method === 'POST') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const b = await body(req);
        let sub; try { sub = await ssoSub(env, b.provider, b.idToken, b.nonce); } catch (e) { return err(req, 'Tautkan gagal: ' + e.message, 401); }
        const col = SSO[b.provider].col, ada = await env.DB.prepare('SELECT id FROM users WHERE ' + col + ' = ?').bind(sub).first();
        if (ada && ada.id !== u.id) return err(req, 'Akun ' + b.provider + ' ini sudah terhubung ke akun Keepo lain.', 409);
        await env.DB.prepare('UPDATE users SET ' + col + ' = ? WHERE id = ?').bind(sub, u.id).run();
        return json(req, { ok: true });
      }
      if (p === '/logout' && req.method === 'POST') {
        const t = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
        if (t) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(t).run();
        return json(req, { ok: true });
      }
      if (p === '/me' && req.method === 'GET') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        return json(req, { user: pub(u), data: u.data ? JSON.parse(u.data) : null });
      }
      if (p === '/sync' && req.method === 'PUT') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const b = await body(req);
        const data = JSON.stringify(b.data || {});
        if (data.length > MAX_DATA) return err(req, 'Data terlalu besar.', 413);
        const week = isoWeek(), wx = Math.max(0, Math.min(MAX_WEEK_XP, b.weekXp | 0)), xp = Math.max(0, b.xp | 0);
        const nick = u.username.startsWith('uji_') ? u.nick : b.nick ? String(b.nick).trim().slice(0, 24) : u.nick;
        await env.DB.prepare('UPDATE users SET data=?, xp=?, week=?, week_xp=?, hidden=?, nick=?, updated_at=? WHERE id=?')
          .bind(data, xp, week, wx, b.hidden ? 1 : 0, nick || u.nick, Date.now(), u.id).run();
        // ringkasan profil sosial (yang sedang dibaca, kata minggu ini, streak). Teks buku tidak pernah dikirim.
        if (b.profile && typeof b.profile === 'object') {
          const pf = JSON.stringify(b.profile);
          if (pf.length <= 6000) await env.DB.prepare('UPDATE users SET profile=? WHERE id=?').bind(pf, u.id).run();
        }
        return json(req, { ok: true, week });
      }
      // Buku di akun: teks per buku disimpan terkompresi (gzip+base64) dan dipotong per BK_CHUNK.
      // Kunci buku (bkey) = hash dari bahasa+judul, dibuat di aplikasi. Hanya pemilik akun yang bisa baca.
      if (p === '/books' && req.method === 'GET') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const r = await env.DB.prepare('SELECT bkey, meta, n, size, updated_at FROM book_meta WHERE user_id=? ORDER BY updated_at DESC').bind(u.id).all();
        return json(req, { books: (r.results || []).map(x => ({ key: x.bkey, meta: JSON.parse(x.meta || '{}'), n: x.n, size: x.size, at: x.updated_at })) });
      }
      const bm = p.match(/^\/books\/([a-f0-9]{16,64})$/);
      if (bm) {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const key = bm[1];
        if (req.method === 'GET') {
          const m = await env.DB.prepare('SELECT meta, n, updated_at FROM book_meta WHERE user_id=? AND bkey=?').bind(u.id, key).first();
          if (!m) return err(req, 'Buku tidak ada di akun.', 404);
          const ch = await env.DB.prepare('SELECT idx, data FROM book_chunk WHERE user_id=? AND bkey=? ORDER BY idx').bind(u.id, key).all();
          const parts = ch.results || [];
          if (parts.length !== m.n) return err(req, 'Buku di akun belum lengkap. Coba lagi nanti.', 409);
          return json(req, { meta: JSON.parse(m.meta || '{}'), data: parts.map(x => x.data).join(''), at: m.updated_at });
        }
        if (req.method === 'DELETE') {
          await env.DB.batch([
            env.DB.prepare('DELETE FROM book_chunk WHERE user_id=? AND bkey=?').bind(u.id, key),
            env.DB.prepare('DELETE FROM book_meta WHERE user_id=? AND bkey=?').bind(u.id, key),
          ]);
          return json(req, { ok: true });
        }
        if (req.method === 'PUT') {
          // satu potongan per permintaan: ?i=0..n-1&n=jumlah. Potongan terakhir menulis meta (buku dianggap lengkap).
          const i = +url.searchParams.get('i'), n = +url.searchParams.get('n');
          if (!Number.isInteger(i) || !Number.isInteger(n) || n < 1 || i < 0 || i >= n || n * BK_CHUNK > BK_MAX + BK_CHUNK) return err(req, 'Potongan tidak valid.');
          const b = await body(req);
          const data = String(b.data || '');
          if (!data || data.length > BK_CHUNK || !/^[A-Za-z0-9+/=]+$/.test(data)) return err(req, 'Isi potongan tidak valid.');
          if (i === 0) {
            const used = await env.DB.prepare('SELECT COALESCE(SUM(size),0) s FROM book_meta WHERE user_id=? AND bkey<>?').bind(u.id, key).first();
            const size = +b.size || 0;
            if (size > BK_MAX) return err(req, 'Buku terlalu besar untuk disimpan di akun.', 413);
            if ((used && +used.s || 0) + size > BK_USER_MAX) return err(req, 'Ruang buku di akun penuh. Hapus buku lama dulu.', 413);
            await env.DB.batch([
              env.DB.prepare('DELETE FROM book_chunk WHERE user_id=? AND bkey=?').bind(u.id, key),
              env.DB.prepare('DELETE FROM book_meta WHERE user_id=? AND bkey=?').bind(u.id, key),
            ]);
          }
          await env.DB.prepare('INSERT OR REPLACE INTO book_chunk (user_id, bkey, idx, data) VALUES (?,?,?,?)').bind(u.id, key, i, data).run();
          if (i === n - 1) {
            const meta = JSON.stringify(b.meta || {}).slice(0, 4000);
            const sz = await env.DB.prepare('SELECT COALESCE(SUM(LENGTH(data)),0) s, COUNT(*) c FROM book_chunk WHERE user_id=? AND bkey=?').bind(u.id, key).first();
            if (+sz.c !== n) return err(req, 'Ada potongan yang hilang. Unggah ulang.', 409);
            await env.DB.prepare('INSERT OR REPLACE INTO book_meta (user_id, bkey, meta, n, size, updated_at) VALUES (?,?,?,?,?,?)').bind(u.id, key, meta, n, +sz.s, Date.now()).run();
          }
          return json(req, { ok: true, i, n });
        }
      }
      // ---------- FYP: status & berbagi bahan bacaan ----------
      // Posting dari profil publik tampil di FYP semua pengguna. Urutan: baru + dari yang kamu ikuti + disukai.
      if (p === '/posts' && req.method === 'POST') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const b = await body(req);
        const text = String(b.text || '').trim().slice(0, 500);
        if (!text) return err(req, 'Tulis statusnya dulu.');
        const day = await env.DB.prepare('SELECT COUNT(*) c FROM posts WHERE user_id=? AND created_at>?').bind(u.id, Date.now() - 864e5).first();
        if (+day.c >= 30) return err(req, 'Maks 30 status per hari.', 429);
        let share = b.share ? String(b.share).slice(0, 16) : null;
        if (share && !(await env.DB.prepare('SELECT id FROM shares WHERE id=? AND user_id=?').bind(share, u.id).first())) share = null;
        const r = await env.DB.prepare('INSERT INTO posts (user_id, text, book, lang, share_id, created_at) VALUES (?,?,?,?,?,?)')
          .bind(u.id, text, b.book ? String(b.book).slice(0, 120) : null, b.lang ? String(b.lang).slice(0, 5) : null, share, Date.now()).run();
        return json(req, { ok: true, id: r.meta.last_row_id });
      }
      if (p === '/fyp' && req.method === 'GET') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const before = +url.searchParams.get('before') || 9e15;
        const r = await env.DB.prepare(`SELECT p.id, p.text, p.book, p.lang, p.share_id, p.created_at, x.username, x.nick, x.hide_titles,
            (SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id) suka,
            (SELECT 1 FROM post_likes l WHERE l.post_id=p.id AND l.user_id=?) aku_suka,
            (SELECT 1 FROM follows f WHERE f.follower_id=? AND f.followee_id=p.user_id) diikuti
          FROM posts p JOIN users x ON x.id=p.user_id
          WHERE p.created_at < ? AND (x.social=1 OR x.id=?)
            AND p.user_id NOT IN (SELECT target_id FROM blokir WHERE user_id=?) AND p.user_id NOT IN (SELECT user_id FROM blokir WHERE target_id=?)
            AND p.id NOT IN (SELECT post_id FROM laporan_post WHERE user_id=?) AND (SELECT COUNT(*) FROM laporan_post r WHERE r.post_id=p.id) < 3
          ORDER BY p.created_at DESC LIMIT 120`).bind(u.id, u.id, before, u.id, u.id, u.id, u.id).all();
        const now = Date.now(), rows = r.results || [];
        // skor sederhana: makin baru makin tinggi; teman diikuti & disukai naik; status sendiri tetap muncul
        const skor = x => -((now - x.created_at) / 36e5) + (x.diikuti ? 12 : 0) + Math.min(+x.suka || 0, 20) * 1.5 + (x.username === u.username ? 6 : 0);
        const top = rows.sort((a, b) => skor(b) - skor(a)).slice(0, 40);
        return json(req, {
          posts: top.map(x => ({ id: x.id, text: x.text, book: x.hide_titles && x.username !== u.username ? (x.book ? 'Sebuah buku' : null) : x.book, lang: x.lang, share: x.share_id, at: x.created_at, username: x.username, nick: x.nick, ai: x.username.startsWith('uji_'), suka: +x.suka || 0, akuSuka: !!x.aku_suka, diikuti: !!x.diikuti, milikku: x.username === u.username })),
          lagi: rows.length === 120 ? Math.min(...rows.map(x => x.created_at)) : null,
        });
      }
      // Moderasi (App Store 1.2): lapor status (tersembunyi untuk pelapor; >=3 laporan = tersembunyi untuk semua) & blokir pengguna
      const lm = p.match(/^\/posts\/(\d+)\/lapor$/);
      if (lm && req.method === 'POST') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const b = await body(req);
        await env.DB.prepare('INSERT OR IGNORE INTO laporan_post (post_id, user_id, alasan, created_at) VALUES (?,?,?,?)').bind(+lm[1], u.id, String(b.alasan || '').slice(0, 200), Date.now()).run();
        return json(req, { ok: true });
      }
      const blm = p.match(/^\/blokir\/([a-z0-9_.-]{1,40})$/);
      if (blm && (req.method === 'POST' || req.method === 'DELETE')) {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const x = await env.DB.prepare('SELECT id FROM users WHERE username=?').bind(blm[1]).first();
        if (!x || x.id === u.id) return err(req, 'Pengguna tidak ditemukan.', 404);
        if (req.method === 'DELETE') { await env.DB.prepare('DELETE FROM blokir WHERE user_id=? AND target_id=?').bind(u.id, x.id).run(); return json(req, { ok: true }); }
        await env.DB.batch([
          env.DB.prepare('INSERT OR IGNORE INTO blokir (user_id, target_id, created_at) VALUES (?,?,?)').bind(u.id, x.id, Date.now()),
          env.DB.prepare('DELETE FROM follows WHERE (follower_id=? AND followee_id=?) OR (follower_id=? AND followee_id=?)').bind(u.id, x.id, x.id, u.id),
        ]);
        return json(req, { ok: true });
      }
      const pm = p.match(/^\/posts\/(\d+)(\/suka)?$/);
      if (pm) {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const id = +pm[1];
        if (pm[2] && req.method === 'POST') {
          const ada = await env.DB.prepare('SELECT 1 k FROM post_likes WHERE post_id=? AND user_id=?').bind(id, u.id).first();
          await env.DB.prepare(ada ? 'DELETE FROM post_likes WHERE post_id=? AND user_id=?' : 'INSERT OR IGNORE INTO post_likes (post_id, user_id, created_at) VALUES (?,?,' + Date.now() + ')').bind(id, u.id).run();
          return json(req, { ok: true, suka: !ada });
        }
        if (!pm[2] && req.method === 'DELETE') {
          await env.DB.batch([
            env.DB.prepare('DELETE FROM post_likes WHERE post_id IN (SELECT id FROM posts WHERE id=? AND user_id=?)').bind(id, u.id),
            env.DB.prepare('DELETE FROM posts WHERE id=? AND user_id=?').bind(id, u.id),
          ]);
          return json(req, { ok: true });
        }
      }
      // ---------- Sosial: profil, ikuti, cari teman ----------
      // Privat (bawaan): hanya pemilik yang lihat. Publik: semua pengguna yang masuk bisa lihat & mengikuti.
      if (p === '/social' && req.method === 'PUT') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const b = await body(req);
        await env.DB.prepare('UPDATE users SET social=?, hide_titles=? WHERE id=?').bind(b.publik ? 1 : 0, b.hideTitles ? 1 : 0, u.id).run();
        if (!b.publik) await env.DB.prepare('DELETE FROM follows WHERE followee_id=?').bind(u.id).run();
        return json(req, { ok: true });
      }
      if (p === '/cari' && req.method === 'GET') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const q = String(url.searchParams.get('q') || '').trim().toLowerCase().replace(/[%_]/g, '').slice(0, 24);
        if (q.length < 2) return json(req, { users: [] });
        const r = await env.DB.prepare('SELECT username, nick, profile FROM users WHERE social=1 AND id<>? AND (username LIKE ? OR LOWER(nick) LIKE ?) ORDER BY updated_at DESC LIMIT 20').bind(u.id, q + '%', '%' + q + '%').all();
        return json(req, { users: (r.results || []).map(x => cardOf(x)) });
      }
      if (p === '/teman' && req.method === 'GET') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const r = await env.DB.prepare('SELECT x.username, x.nick, x.profile, x.hide_titles FROM follows f JOIN users x ON x.id=f.followee_id WHERE f.follower_id=? AND x.social=1 ORDER BY x.updated_at DESC LIMIT 100').bind(u.id).all();
        return json(req, { users: (r.results || []).map(x => cardOf(x)) });
      }
      const um = p.match(/^\/u\/([a-z0-9_]{3,20})$/);
      if (um && req.method === 'GET') {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const x = await env.DB.prepare('SELECT id, username, nick, xp, profile, social, hide_titles, created_at FROM users WHERE username=?').bind(um[1]).first();
        const self = x && x.id === u.id;
        if (!x || (!x.social && !self)) return err(req, 'Profil ini privat.', 404);
        const [fo, fi, me] = await Promise.all([
          env.DB.prepare('SELECT COUNT(*) c FROM follows f JOIN users y ON y.id=f.follower_id WHERE f.followee_id=?').bind(x.id).first(),
          env.DB.prepare('SELECT COUNT(*) c FROM follows WHERE follower_id=?').bind(x.id).first(),
          env.DB.prepare('SELECT 1 k FROM follows WHERE follower_id=? AND followee_id=?').bind(u.id, x.id).first(),
        ]);
        return json(req, { ...cardOf(self ? { ...x, hide_titles: 0 } : x), xp: x.xp, publik: !!x.social, self, diikuti: !!me, pengikut: +fo.c, mengikuti: +fi.c, sejak: x.created_at, premium: !!x.premium || x.username === 'chiko' });
      }
      const fm = p.match(/^\/ikuti\/([a-z0-9_]{3,20})$/);
      if (fm && (req.method === 'POST' || req.method === 'DELETE')) {
        const u = await authUser(req, env); if (!u) return err(req, 'Sesi habis, masuk lagi ya.', 401);
        const x = await env.DB.prepare('SELECT id, social FROM users WHERE username=?').bind(fm[1]).first();
        if (!x || x.id === u.id) return err(req, 'Pengguna tidak ditemukan.', 404);
        if (req.method === 'DELETE') { await env.DB.prepare('DELETE FROM follows WHERE follower_id=? AND followee_id=?').bind(u.id, x.id).run(); return json(req, { ok: true }); }
        if (!x.social) return err(req, 'Profil ini privat.', 403);
        const n = await env.DB.prepare('SELECT COUNT(*) c FROM follows WHERE follower_id=?').bind(u.id).first();
        if (+n.c >= 300) return err(req, 'Maks 300 teman yang diikuti.', 400);
        await env.DB.prepare('INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)').bind(u.id, x.id, Date.now()).run();
        return json(req, { ok: true });
      }
      if (p === '/leaderboard' && req.method === 'GET') {
        const week = isoWeek(), u = await authUser(req, env);
        const top = (await env.DB.prepare('SELECT nick, username, week_xp FROM users WHERE week = ? AND hidden = 0 AND week_xp > 0 ORDER BY week_xp DESC, updated_at ASC LIMIT 50').bind(week).all()).results;
        let me = null;
        if (u) {
          const wx = u.week === week ? u.week_xp : 0;
          const ahead = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE week = ? AND hidden = 0 AND week_xp > ?').bind(week, wx).first();
          me = { nick: u.nick, username: u.username, week_xp: wx, rank: u.hidden ? null : ahead.n + 1, hidden: !!u.hidden };
        }
        return json(req, { week, top: top.map((r, i) => ({ rank: i + 1, nick: r.nick, username: r.username, week_xp: r.week_xp })), me });
      }
      if (p === '/share' && req.method === 'POST') {
        const u = await authUser(req, env); if (!u) return err(req, 'Masuk dulu untuk membagikan cerita.', 401);
        const { title = '', lang = 'en', paras = [] } = await body(req);
        if (!Array.isArray(paras) || !paras.length) return err(req, 'Ceritanya kosong.');
        const bodyStr = JSON.stringify(paras.map(String));
        if (bodyStr.length > MAX_SHARE) return err(req, 'Cerita terlalu panjang untuk dibagikan (maks ±1,9 MB teks).', 413);
        const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM shares WHERE user_id = ?').bind(u.id).first();
        if (cnt.n >= 50) return err(req, 'Batas 50 cerita dibagikan per akun.', 429);
        const id = shareId();
        await env.DB.prepare('INSERT INTO shares (id, user_id, title, lang, body, size, created_at) VALUES (?,?,?,?,?,?,?)')
          .bind(id, u.id, String(title).slice(0, 200) || 'Cerita', String(lang).slice(0, 10), bodyStr, bodyStr.length, Date.now()).run();
        return json(req, { id });
      }
      const m = p.match(/^\/share\/([a-z0-9]{6,12})$/);
      if (m && req.method === 'GET') {
        const s = await env.DB.prepare('SELECT s.*, u.nick FROM shares s JOIN users u ON u.id = s.user_id WHERE s.id = ?').bind(m[1]).first();
        if (!s) return err(req, 'Link cerita tidak ditemukan.', 404);
        await env.DB.prepare('UPDATE shares SET opens = opens + 1 WHERE id = ?').bind(m[1]).run();
        return json(req, { id: s.id, title: s.title, lang: s.lang, by: s.nick, paras: JSON.parse(s.body) });
      }
      // Jelaskan kalimat (AI gratis, Workers AI): hanya saat diminta, jatah harian per akun/perangkat.
      if (p === '/jelaskan' && req.method === 'POST') {
        const b = await body(req), u = await authUser(req, env);
        const dev = String(b.dev || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
        if (!u && dev.length < 8) return err(req, 'Perangkat belum dikenali.');
        const who = u ? 'u' + u.id : 'd' + dev, day = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS ai_kuota (who TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (who, day))').run();
        const row = await env.DB.prepare('SELECT n FROM ai_kuota WHERE who=? AND day=?').bind(who, day).first();
        const used = row ? row.n : 0;
        const vip = !!(u && OWNER_USERS.includes(String(u.username || '').toLowerCase()));
        if (b.cek) return json(req, vip ? { sisa: 9999, jatah: 9999, premium: true } : { sisa: Math.max(0, AI_JATAH - used), jatah: AI_JATAH });
        const sent = String(b.sent || '').trim().slice(0, 600);
        if (!sent) return err(req, 'Kalimatnya kosong.');
        if (!vip && used >= AI_JATAH) return json(req, { error: 'Jatah AI hari ini habis. Balik lagi besok ya.', habis: true, sisa: 0, jatah: AI_JATAH }, 429);
        if (!env.AI) return err(req, 'Fitur AI belum aktif di server.', 503);
        const lang = String(b.lang || '').slice(0, 10), arti = String(b.arti || '').slice(0, 600);
        // jatah dipotong dulu supaya tidak bisa ditembus permintaan paralel
        await env.DB.prepare('INSERT INTO ai_kuota (who, day, n) VALUES (?,?,1) ON CONFLICT(who, day) DO UPDATE SET n = n + 1').bind(who, day).run();
        let out = '';
        try {
          // llama-3.1-8b-instruct-fp8 dipensiunkan Cloudflare 20 Nov 2026 -> Gemma 4 (mode berpikir dimatikan supaya cepat & hemat)
          const r = await env.AI.run('@cf/google/gemma-4-26b-a4b-it', { max_tokens: 350, chat_template_kwargs: { enable_thinking: false }, messages: [
            { role: 'system', content: 'Kamu guru bahasa untuk pembelajar level A2-B1. Jawab HANYA dalam Bahasa Indonesia santai, singkat (maks 90 kata), format 3 baris: "Arti: ...", "Struktur: ..." (peran kata/tata bahasa penting), "Nuansa: ..." (nada, kesopanan, atau idiom; tulis "tidak ada yang khusus" bila tak ada). Jangan mengarang; kalau ragu, bilang ragu.' },
            { role: 'user', content: `Bahasa kalimat: ${lang}\nKalimat: ${sent}` + (arti ? `\nArti dari mesin (bisa meleset): ${arti}` : '') }] });
          const c0 = r && r.choices && r.choices[0] && r.choices[0].message;
          out = String((c0 && c0.content) || (r && (r.response || r.result)) || '').trim().slice(0, 1200);
        } catch (e) { out = ''; }
        if (!out) {
          await env.DB.prepare('UPDATE ai_kuota SET n = MAX(0, n - 1) WHERE who=? AND day=?').bind(who, day).run();
          return err(req, 'AI lagi sibuk. Coba lagi sebentar ya.', 502);
        }
        return json(req, { teks: out, sisa: vip ? 9999 : Math.max(0, AI_JATAH - used - 1), jatah: vip ? 9999 : AI_JATAH, premium: vip });
      }
      if (p === '/jelaskan/lapor' && req.method === 'POST') {
        const b = await body(req), u = await authUser(req, env);
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS ai_lapor (id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT, lang TEXT, sent TEXT, teks TEXT, at INTEGER)').run();
        await env.DB.prepare('INSERT INTO ai_lapor (who, lang, sent, teks, at) VALUES (?,?,?,?,?)').bind(u ? 'u' + u.id : 'd' + String(b.dev || '').slice(0, 40), String(b.lang || '').slice(0, 10), String(b.sent || '').slice(0, 600), String(b.teks || '').slice(0, 1200), Date.now()).run();
        return json(req, { ok: true });
      }
      return err(req, 'Tidak ditemukan.', 404);
    } catch (e) {
      return err(req, 'Server error: ' + (e && e.message || e), 500);
    }
  }
};
