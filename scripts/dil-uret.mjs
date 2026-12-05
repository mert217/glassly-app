// Tüm diller için arayüz çevirisini bir kez üretir ve public/app/lang/<dil>.js dosyalarına yazar.
// Kullanım:   node scripts/dil-uret.mjs                 (hepsi)
//             node scripts/dil-uret.mjs de,fr           (sadece seçilenler)
//             node scripts/dil-uret.mjs --site https://glassly.biz
// Önce siteyi yayınla (wrangler deploy): çeviriyi sitedeki /api/translate ucundan alır.
// en.js değişince bunu tekrar çalıştır.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const si = args.indexOf('--site');
const SITE = (si >= 0 ? args[si + 1] : 'https://glassly-ai.ahmetmertevci.workers.dev').replace(/\/$/, '');
const only = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--site')[0]?.split(',').filter(Boolean);
const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'public', 'app', 'lang');
const CODES = ['de', 'es', 'fr', 'it', 'pt', 'ru', 'uk', 'pl', 'nl', 'sv', 'cs', 'ro', 'hu', 'el', 'az', 'ar', 'fa', 'he', 'hi', 'bn', 'id', 'ms', 'vi', 'th', 'ja', 'ko', 'zh-CN', 'zh-TW'];

const src = fs.readFileSync(path.join(DIR, 'en.js'), 'utf8');
const en = JSON.parse(src.slice(src.indexOf('.en=') + 4, src.lastIndexOf('}') + 1));
const values = [...new Set(Object.values(en))];

async function chunk(lang, texts) {
  for (let t = 1; t <= 4; t++) {
    try {
      const r = await fetch(SITE + '/api/translate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang, texts }) });
      if (r.ok) { const j = await r.json(); if (j.error) console.warn('   uyarı:', j.error); return j.texts || []; }
      console.warn('   HTTP', r.status, (await r.text()).slice(0, 120));
    } catch (e) { console.warn('   ağ hatası:', e.message); }
    await new Promise((ok) => setTimeout(ok, 1500 * t));
  }
  return [];
}

async function translateAll(lang) {
  const out = {};
  const parts = []; for (let i = 0; i < values.length; i += 10) parts.push(values.slice(i, i + 10));
  for (let i = 0; i < parts.length; i += 6) {
    await Promise.all(parts.slice(i, i + 6).map(async (p) => { const r = await chunk(lang, p); p.forEach((v, k) => { if (r[k]) out[v] = r[k]; }); }));
  }
  return out;
}

const todo = (only?.length ? CODES.filter((c) => only.includes(c)) : CODES);
const done = {};
for (const code of todo) {
  const base = code.startsWith('zh') ? 'zh' : code;
  process.stdout.write(`${code} ... `);
  // zh-CN ve zh-TW aynı model çıktısını paylaşır
  done[base] ||= await translateAll(code);
  const tr = done[base];
  const dict = {}; let miss = 0;
  for (const [k, v] of Object.entries(en)) { if (tr[v]) dict[k] = tr[v]; else { dict[k] = v; miss++; } }
  fs.writeFileSync(path.join(DIR, code + '.js'), `window.GLASSLY_I18N=window.GLASSLY_I18N||{};window.GLASSLY_I18N[${JSON.stringify(code)}]=${JSON.stringify(dict)};\n`);
  console.log(miss ? `${Object.keys(dict).length - miss}/${Object.keys(dict).length} (eksikler İngilizce kaldı)` : 'tamam');
}
console.log('\nBitti. Şimdi: git add -A && git commit -m "Dil dosyaları" && git push && npx wrangler deploy');
