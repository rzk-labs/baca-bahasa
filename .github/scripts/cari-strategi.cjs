// Pencarian strategi Keepo bertahap (greedy) + simulasi Monte Carlo Jan–Jun 2027.
// Tiap putaran: coba tambah/ganti SATU tuas, pilih yang menaikkan skor paling besar, stop bila naik <5%.
// Skor = median laba bersih Juni (pendapatan bulanan - belanja bulanan), syarat: waktu founder <=4 jam/minggu,
// peluang rugi kumulatif > Rp3 jt < 20%.
const N=+process.env.N||3000, u=(a,b)=>a+Math.random()*(b-a), lu=(a,b)=>Math.exp(u(Math.log(a),Math.log(b)));
const med=a=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length/2)]}, pct=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor(p*(s.length-1))]};
// Tuas: jam = jam founder/minggu, grup = saling meniadakan (pilih satu)
const TUAS={
  meta:   {nama:'Kunci Meta: Threads+Reels otomatis', jam:0.3},
  inggris:{nama:'Tampilan Inggris + pasar global (harga US$4,99)', jam:0},
  seo:    {nama:'Halaman cerita publik (Google)', jam:0},
  aso:    {nama:'App Store v1.1 + kata kunci', jam:0.3},
  ref:    {nama:'Ajak teman = Premium 1 minggu', jam:0},
  aktiv:  {nama:'Sprint aktivasi (tim agent)', jam:0},
  tahan:  {nama:'Sprint bertahan: pengingat + target harian', jam:0},
  guru:   {nama:'Program guru/kelas (agen cari guru, founder setujui)', jam:1},
  infl:   {nama:'Mikro-influencer buku (4 post/bln, Rp300 rb/post)', jam:1},
  ads25:  {nama:'Iklan Meta Rp25 rb/hari', jam:0.3, grup:'ads'},
  ads75:  {nama:'Iklan Meta Rp75 rb/hari', jam:0.3, grup:'ads'},
  ads200: {nama:'Iklan Meta Rp200 rb/hari', jam:0.3, grup:'ads'},
  tahun:  {nama:'Paket tahunan Rp249 rb di samping bulanan', jam:0, grup:'harga'},
  soft:   {nama:'Gratis 1 buku/7 hari, lalu Premium (soft paywall)', jam:0, grup:'harga'},
  h49:    {nama:'Harga Rp49 rb/bulan', jam:0, grup:'harga'},
  feb:    {nama:'Premium mulai Feb (bukan Mar)', jam:0},
  viral:  {nama:'Kejar viral Threads: Buku Formula T-1..T-10, 3x/hari, link di balasan sendiri', jam:0.3},
};
function sim(S){
  const has=k=>S.includes(k); const laba=[],kum=[],baru6=[],pay6=[],pend6=[];
  for(let i=0;i<N;i++){
    const P=+process.env.P||1, G=+(process.env.G||1); let boost=1; const tumbuh=u(1.1,1.5);
    let akt=u(0.10,0.35)+(has('aktiv')?u(0.05,0.15):0);
    let tahan=u(0.15,0.35)+(has('tahan')?u(0.05,0.12):0);
    let konv=u(0.04,0.12);            // pembaca -> bayar (setara 1-3% unduh->bayar, acuan freemium 2,2%)
    let churn=u(0.10,0.20), harga=29000;
    if(has('tahun')){konv*=1.1;churn*=0.6;harga=26500;}
    if(has("soft")){konv*=1+(u(1.6,2.5)-1)*P;akt*=0.85;}
    if(has('h49')){konv*=u(0.55,0.8);harga=49000;}
    const bayarSiap=Math.random()<(P<1?0.6:0.75), mulai=has('feb')?1:2;
    const kRef=has('ref')?u(0.05,0.20):0;
    let wau=0,pay=0,payAsing=0,cash=0,guru=0;
    for(let m=0;m<6;m++){
      const g=Math.pow(tumbuh,m); let baru=lu(15,30)+lu(2,40)*g, asing=0, belanja=0, aktEx=0, baruGuru=0;
      if(has('meta')) baru+=boost*(300*u(.05,.25)*u(.4,.7)+90*lu(50,500)*u(.002,.01)+30*lu(100,2000)*u(.001,.005))*g*P;
      if(has('inggris')&&m>=1) asing+=(90*u(.1,.3)+lu(10,150))*g;   // balasan asing + Reddit/HN/Product Hunt
      if(has('seo')&&m>=2) baru+=lu(10,200)*Math.pow(tumbuh,m-2);
      if(has('viral')){ const pv=u(0.05,0.30)*(has('meta')?1:0.33)*(P<1?0.6:1);
        if(Math.random()<pv){ baru+=lu(5e4,1e6)*u(0.0005,0.003); boost*=u(1.2,1.8); } }
      if(has('aso')) baru+=lu(5,40)*g;
      if(has('infl')){ baru+=4*lu(20,250); belanja+=1.2e6; }
      for(const [k,rp] of [['ads25',25e3],['ads75',75e3],['ads200',200e3]]) if(has(k)){ belanja+=rp*30; baru+=rp*30/lu(2000,10000)*(m>0?1:0.7); } // Rp2-10 rb per pengguna web
      if(has('guru')){ guru+=u(1,6)*Math.pow(1.2,m); baruGuru=guru*u(10,30)*0.5*P*G; baru+=baruGuru; aktEx=baruGuru*u(0.3,0.6); }
      baru*=1+kRef; asing*=1+kRef;
      const pembaca=baru*akt+aktEx+asing*akt*0.8;
      wau=wau*tahan+pembaca*u(0.3,0.6);
      let pend=0;
      if(bayarSiap&&m>=mulai){
        const bagiAsing=(asing*akt*0.8)/Math.max(1,pembaca);
        const baruPay=(pembaca+wau*0.3)*konv*(has('ref')?0.97:1);
        pay=pay*(1-churn)+baruPay*(1-bagiAsing); payAsing=payAsing*(1-churn)+baruPay*bagiAsing*0.6;
        pend=pay*harga*0.9+payAsing*80000*0.85;  // potongan toko/payment
      }
      cash+=pend-belanja;
      if(m===5){laba.push(pend-belanja);baru6.push(baru+asing);pay6.push(pay+payAsing);pend6.push(pend);}
    }
    kum.push(cash);
  }
  const jam=S.reduce((a,k)=>a+TUAS[k].jam,0), rugi=kum.filter(x=>x<-3e6).length/N;
  return {skor:med(laba),laba10:pct(laba,.1),laba90:pct(laba,.9),kum:med(kum),rugi,jam,baru:med(baru6),pay:med(pay6),pend:med(pend6),ok:jam<=4&&rugi<0.2};
}
const f=x=>'Rp'+Math.round(x/1000).toLocaleString('id-ID')+' rb';
let S=[], cur=sim(S), it=0; const log=[];
console.log(`Awal (tanpa tuas): laba Juni ${f(cur.skor)}`);
while(it<12){ it++;
  let best=null;
  for(const k of Object.keys(TUAS)){ if(S.includes(k)) continue;
    const g=TUAS[k].grup; const S2=[...S.filter(x=>!(g&&TUAS[x].grup===g)),k]; const r=sim(S2);
    if(r.ok&&(!best||r.skor>best.r.skor)) best={k,S2,r}; }
  if(!best||best.r.skor<cur.skor+Math.max(5000,Math.abs(cur.skor)*0.05)){console.log(`Putaran ${it}: tidak ada tuas yang menaikkan >5% → berhenti`);break;}
  S=best.S2; cur=best.r;
  const l=`Putaran ${it}: + ${TUAS[best.k].nama} → laba Juni ${f(cur.skor)} (10–90%: ${f(cur.laba10)}…${f(cur.laba90)}), pengguna baru Jun ${Math.round(cur.baru)}, pembayar ${Math.round(cur.pay)}, kumulatif ${f(cur.kum)}, rugi>3jt ${Math.round(cur.rugi*100)}%, jam ${cur.jam.toFixed(1)}/mg`;
  console.log(l); log.push(l);
}
console.log('\nSTRATEGI AKHIR:', S.map(k=>TUAS[k].nama).join(' | '));
// Kepekaan: buang satu tuas dari strategi akhir
console.log('\nSumbangan tiap tuas (laba Juni kalau tuas itu DIBUANG):');
for(const k of S){ const r=sim(S.filter(x=>x!==k)); console.log(`- tanpa ${TUAS[k].nama}: ${f(r.skor)}`); }
// Pembanding: target agresif butuh apa
for(const k of ['ads200']) { const r=sim([...S.filter(x=>TUAS[x].grup!=='ads'),k]); console.log(`\nPembanding +${TUAS[k].nama}: laba ${f(r.skor)}, pendapatan ${f(r.pend)}, rugi>3jt ${Math.round(r.rugi*100)}%`); }
