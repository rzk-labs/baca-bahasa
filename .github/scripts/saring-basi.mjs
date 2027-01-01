// Buang calon Threads yang basi dari .kepo-tmp/hasil.md.
// Kode posting Threads (mis. DaC1QnEEcWR) menyimpan waktu terbit: id >> 23 = milidetik sejak epoch Instagram.
// Item yang link Threads-nya lebih tua dari BATAS_HARI dihapus; "tanggal tak jelas" diganti tanggal asli.
import fs from 'node:fs';

const FILE = process.argv[2] || '.kepo-tmp/hasil.md';
const BATAS_HARI = Number(process.env.BATAS_HARI || 30);
const ABJAD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const EPOCH_IG = 1314220021721;

export function tanggalThreads(kode) {
  if (!/^[A-Za-z0-9_-]{8,}$/.test(kode)) return null;
  let id = 0n;
  for (const ch of kode.slice(0, 11)) id = id * 64n + BigInt(ABJAD.indexOf(ch));
  const ms = Number(id >> 23n) + EPOCH_IG;
  const d = new Date(ms);
  return d.getFullYear() >= 2023 && ms <= Date.now() + 864e5 ? d : null; // tolak hasil aneh
}

if (!fs.existsSync(FILE)) process.exit(0);
const baris = fs.readFileSync(FILE, 'utf8').split('\n');
const awalItem = l => /^\s*(\d+\.\s*)?-\s*\[[ x]\]/.test(l) || /^\s*\d+\.\s+\*\*/.test(l);

const keluar = []; let blok = null; const dibuang = [];
const tutup = () => {
  if (!blok) return;
  const teks = blok.join('\n');
  const m = teks.match(/threads\.(?:com|net)\/@([\w.]+)\/post\/([A-Za-z0-9_-]+)/);
  const d = m && tanggalThreads(m[2]);
  if (d && (Date.now() - d) / 864e5 > BATAS_HARI) dibuang.push(`@${m[1]} (${d.toISOString().slice(0, 10)})`);
  else keluar.push(d ? teks.replace(/tanggal tak jelas/i, d.toISOString().slice(0, 10)) : teks);
  blok = null;
};
for (const l of baris) {
  if (awalItem(l)) { tutup(); blok = [l]; }
  else if (blok && (/^\s/.test(l) || l.trim() === '')) blok.push(l);
  else { tutup(); keluar.push(l); }
}
tutup();
if (dibuang.length) keluar.push('', `_🗑️ ${dibuang.length} calon Threads basi (>${BATAS_HARI} hari) dibuang: ${dibuang.join(', ')}_`);
fs.writeFileSync(FILE, keluar.join('\n'));
console.log(`Saring basi: ${dibuang.length} dibuang`);
