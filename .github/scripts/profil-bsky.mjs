// Perbarui bio akun Bluesky Keepo (sekali jalan, manual lewat workflow kepo-profil).
// Rahasia: BSKY_HANDLE, BSKY_APP_PASSWORD. Hanya mengganti deskripsi; nama & foto dipertahankan.
import { AtpAgent } from '@atproto/api';
export const BIO = 'Belajar bahasa asing lewat membaca 📖 Ketuk kata → arti + cara baca (pinyin, furigana). Inggris · 中文 · 日本語 · 한국어. Gratis.\nLearn languages by reading.\nDibuat founder indie 🇮🇩\nhttps://apps.apple.com/id/app/id6835356338?ct=bsky-profil';
if ([...new Intl.Segmenter().segment(BIO)].length > 256) { console.error('Bio > 256 huruf'); process.exit(1); }
const { BSKY_HANDLE: H, BSKY_APP_PASSWORD: P } = process.env;
if (!H || !P) { console.log('Rahasia Bluesky kosong, dilewati.'); process.exit(0); }
const a = new AtpAgent({ service: 'https://bsky.social' });
await a.login({ identifier: H, password: P });
await a.upsertProfile((old = {}) => ({ ...old, description: BIO }));
const p = await a.getProfile({ actor: a.session.did });
console.log(p.data.description === BIO ? '✅ Bio Bluesky diperbarui' : '❌ Bio tidak berubah');
