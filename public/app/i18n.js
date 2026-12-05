// Dil seçimi ve arayüz çevirisi. Kaynak metin Türkçe; hazır sözlüğü olmayan diller sunucudaki çeviri modeliyle çevrilir.
(() => {
  const KEY = 'glassly.lang';
  const L = [['tr','Türkçe'],['en','English'],['de','Deutsch'],['es','Español'],['fr','Français'],['it','Italiano'],['pt','Português'],['ru','Русский'],['uk','Українська'],['pl','Polski'],['nl','Nederlands'],['sv','Svenska'],['cs','Čeština'],['ro','Română'],['hu','Magyar'],['el','Ελληνικά'],['az','Azərbaycanca'],['ar','العربية'],['fa','فارسی'],['he','עברית'],['hi','हिन्दी'],['bn','বাংলা'],['id','Bahasa Indonesia'],['ms','Bahasa Melayu'],['vi','Tiếng Việt'],['th','ไทย'],['ja','日本語'],['ko','한국어'],['zh-CN','简体中文'],['zh-TW','繁體中文']];
  const RTL = ['ar', 'fa', 'he'];
  // Hazır çevrilmiş sayfa (ör. /en/): <html data-static="en">. Kendi içinde çevirme yapmaz, başka dil seçilirse ana sayfaya gider.
  const STATIC = document.documentElement.dataset.static || '';
  // Ülke koduna göre varsayılan dil (konum, sunucudan IP ile alınır; izin istemez)
  const C = { TR:'tr', CY:'tr', AZ:'az', DE:'de', AT:'de', CH:'de', LI:'de', ES:'es', MX:'es', AR:'es', CO:'es', CL:'es', PE:'es', VE:'es', EC:'es', UY:'es', PY:'es', BO:'es', CR:'es', PA:'es', GT:'es', DO:'es', CU:'es', HN:'es', NI:'es', SV:'es', FR:'fr', LU:'fr', MC:'fr', SN:'fr', CI:'fr', IT:'it', SM:'it', PT:'pt', BR:'pt', AO:'pt', MZ:'pt', RU:'ru', BY:'ru', KZ:'ru', UA:'uk', PL:'pl', NL:'nl', BE:'nl', SE:'sv', CZ:'cs', RO:'ro', MD:'ro', HU:'hu', GR:'el', SA:'ar', AE:'ar', EG:'ar', IQ:'ar', JO:'ar', KW:'ar', QA:'ar', BH:'ar', OM:'ar', YE:'ar', SY:'ar', LB:'ar', LY:'ar', DZ:'ar', MA:'ar', TN:'ar', SD:'ar', IR:'fa', AF:'fa', IL:'he', IN:'hi', BD:'bn', ID:'id', MY:'ms', BN:'ms', VN:'vi', TH:'th', JP:'ja', KR:'ko', CN:'zh-CN', SG:'zh-CN', TW:'zh-TW', HK:'zh-TW', MO:'zh-TW', US:'en', GB:'en', CA:'en', AU:'en', NZ:'en', IE:'en' };
  // Konumdan dil bul; olmazsa (hata, zaman aşımı, listede yok) null döner
  const detect = () => new Promise((ok) => {
    const t = setTimeout(() => ok(null), 3000);
    nativeFetch('/api/geo', { cache: 'no-store' }).then((r) => r.json()).then((j) => { clearTimeout(t); ok(C[j.country] || null); }).catch(() => { clearTimeout(t); ok(null); });
  });
  let lang = ''; try { lang = localStorage.getItem(KEY) || ''; } catch {}
  const set = (c) => { try { localStorage.setItem(KEY, c); } catch {} };

  // Sohbet isteklerine dil bilgisini ekle: yapay zeka bu dilde cevap verir
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (u, o = {}) => {
    try {
      if (lang && lang !== 'tr' && String(u).includes('/api/chat')) {
        const h = new Headers(o.headers || {}); h.set('x-glassly-lang', lang); o = { ...o, headers: h };
      }
    } catch {}
    return nativeFetch(u, o);
  };

  function loadDict(code) {
    const tryLoad = (c) => new Promise((ok) => {
      if (window.GLASSLY_I18N?.[c]) return ok(window.GLASSLY_I18N[c]);
      const s = document.createElement('script'); s.src = `/app/lang/${c}.js`;
      s.onload = () => ok(window.GLASSLY_I18N?.[c] || null); s.onerror = () => ok(null);
      document.head.appendChild(s);
    });
    return tryLoad(code).then((d) => d || (code.includes('-') ? tryLoad(code.split('-')[0]) : null));
  }

  function translate(dict) {
    const tx = (s) => { const k = s.trim(); const v = k && dict[k]; return v ? s.replace(k, () => v) : s; };
    const attrs = ['placeholder', 'title', 'aria-label', 'alt'];
    const fixText = (n) => { const v = tx(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; };
    const fixEl = (el) => { for (const a of attrs) { const v = el.getAttribute?.(a); if (v) { const t = tx(v); if (t !== v) el.setAttribute(a, t); } } };
    const walk = (root) => {
      if (root.nodeType === 3) return fixText(root);
      if (root.nodeType !== 1 || /^(SCRIPT|STYLE|CODE|PRE)$/.test(root.tagName)) return;
      fixEl(root);
      const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (n.nodeType === 3) { if (!n.parentElement?.closest('code,pre,script,style')) fixText(n); } else fixEl(n);
      }
    };
    const refresh = () => { if (document.title) { const t = tx(document.title); if (t !== document.title) document.title = t; } walk(document.body); };
    refresh();
    new MutationObserver((ms) => {
      for (const m of ms) {
        if (m.type === 'characterData') { if (!m.target.parentElement?.closest('code,pre')) fixText(m.target); }
        else if (m.type === 'attributes') fixEl(m.target);
        else m.addedNodes.forEach(walk);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: attrs });
    return refresh;
  }

  function apply() {
    document.documentElement.lang = lang;
    document.documentElement.dir = RTL.includes(lang) ? 'rtl' : 'ltr';
    if (lang === 'tr') return;
    loadDict(lang).then((d) => {
      if (d) return translate(d);
      // Bu dilin hazır sözlüğü yok: İngilizce sözlüğü kaynak alıp makine çevirisiyle doldur
      return loadDict('en').then((en) => en && machine(en));
    });
  }

  // Sunucudaki çeviri modeliyle çevirir, sonucu bu tarayıcıda saklar (ikinci açılışta anında gelir)
  function machine(en) {
    const MK = 'glassly.mt.v1.' + lang;
    let cache = {}; try { cache = JSON.parse(localStorage.getItem(MK) || '{}') || {}; } catch {}
    const dict = {};
    const fill = () => { for (const [k, v] of Object.entries(en)) if (cache[v]) dict[k] = cache[v]; };
    fill();
    const refresh = translate(dict);
    // Ekranda şu an görünen metinler öne alınır, böylece önce onlar çevrilir
    const shown = document.body.innerText || '';
    const seen = new Set(), rank = {};
    for (const [k, v] of Object.entries(en)) rank[v] = Math.min(rank[v] ?? 1, shown.includes(k) ? 0 : 1);
    const need = Object.values(en).filter((v) => !cache[v] && !seen.has(v) && seen.add(v)).sort((a, b) => rank[a] - rank[b]);
    const chunks = []; for (let i = 0; i < need.length; i += 10) chunks.push(need.slice(i, i + 10));
    const run = async (texts) => {
      try {
        const r = await nativeFetch('/api/translate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang, texts }) });
        if (!r.ok) { console.warn('[glassly i18n] /api/translate', r.status, await r.text().catch(() => '')); return; }
        const j = await r.json();
        if (j.error) console.warn('[glassly i18n] çeviri hatası:', j.error);
        texts.forEach((t, i) => { if (j.texts?.[i]) cache[t] = j.texts[i]; });
      } catch (e) { console.warn('[glassly i18n]', e); }
      // Her parça gelir gelmez ekrana yansıt
      fill(); refresh();
      try { localStorage.setItem(MK, JSON.stringify(cache)); } catch {}
    };
    // Tüm parçaları aynı anda iste (sırayla beklemek yavaştı)
    chunks.forEach(run);
  }

  const css = document.createElement('style');
  css.textContent = `.gl-lang{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(10,12,22,.78);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);font-family:inherit}
.gl-lang>div{width:min(560px,100%);max-height:88vh;display:flex;flex-direction:column;gap:12px;padding:20px;border-radius:22px;background:rgba(30,34,52,.92);color:#fff;border:1px solid rgba(255,255,255,.14)}
.gl-lang h2{margin:0;font-size:20px}.gl-lang p{margin:0;opacity:.7;font-size:14px}
.gl-lang input{padding:11px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.08);color:#fff;font:inherit;outline:0}
.gl-lang .g{overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.gl-lang button{padding:11px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.07);color:#fff;font:inherit;cursor:pointer;text-align:start}
.gl-lang button:hover,.gl-lang button.on{background:rgba(120,140,255,.35);border-color:rgba(160,175,255,.7)}
.gl-globe{position:fixed;top:10px;inset-inline-end:10px;z-index:9000;width:34px;height:34px;border-radius:50%;border:1px solid rgba(128,128,128,.35);background:rgba(128,128,128,.18);backdrop-filter:blur(8px);cursor:pointer;font-size:16px;line-height:1}
.gl-globe.in-nav{position:static;flex:none;margin-inline:4px;width:auto;height:34px;padding:0 12px;border-radius:999px;font-size:13px;color:inherit;font-family:inherit;white-space:nowrap}`;
  document.head.appendChild(css);

  function picker(first) {
    const guess = (navigator.language || 'en'); const pre = (L.find(([c]) => c.toLowerCase() === guess.toLowerCase()) || L.find(([c]) => c === guess.split('-')[0]) || ['en'])[0];
    const o = document.createElement('div'); o.className = 'gl-lang'; o.setAttribute('role', 'dialog');
    o.innerHTML = '<div><h2>Choose your language · Dil seç</h2><p>Glassly answers in your language. · Glassly seçtiğin dilde cevap verir.</p><input type="search" placeholder="Search · Ara" aria-label="Search" /><div class="g"></div></div>';
    const g = o.querySelector('.g'), q = o.querySelector('input');
    const draw = () => { g.textContent = ''; const f = q.value.trim().toLowerCase(); for (const [c, n] of L) { if (f && !(n.toLowerCase().includes(f) || c.toLowerCase().includes(f))) continue; const b = document.createElement('button'); b.type = 'button'; b.textContent = n; if (c === (lang || pre)) b.className = 'on'; b.onclick = () => { set(c); if (STATIC) { if (c === STATIC) o.remove(); else location.href = '/'; return; } if (first && c === 'tr' && !lang) { lang = c; o.remove(); apply(); } else location.reload(); }; g.appendChild(b); } };
    q.oninput = draw; draw(); document.body.appendChild(o);
    if (!first) o.addEventListener('click', (e) => { if (e.target === o) o.remove(); });
  }

  function addGlobe() {
    if (document.querySelector('.gl-globe')) return;
    const b = document.createElement('button'); b.className = 'gl-globe'; b.type = 'button'; b.textContent = '🌐'; b.title = 'Language'; b.setAttribute('aria-label', 'Language'); b.onclick = () => picker(false);
    // Tanıtım sayfasında menünün içine, uygulamada sağ üste koy
    const nav = document.querySelector('header.nav nav');
    if (nav) { b.classList.add('in-nav'); b.textContent = '🌐 Language'; b.title = 'Dil / Language'; nav.insertBefore(b, nav.lastElementChild); } else document.body.appendChild(b);
  }
  // Ayarlar > Görünüm ve ses içindeki dil listesi (#sLang)
  function fillSettings() {
    const sel = document.getElementById('sLang'); if (!sel) return;
    for (const [c, n] of L) { const o = document.createElement('option'); o.value = c; o.textContent = n; sel.appendChild(o); }
    sel.value = lang || 'tr';
    sel.onchange = () => { set(sel.value); location.reload(); };
  }

  function boot() {
    fillSettings();
    if (STATIC) { if (!lang) { lang = STATIC; set(STATIC); } addGlobe(); return; }
    if (lang) { apply(); addGlobe(); return; }
    // Arama motoru ve reklam tarayıcıları kaynak dilde (Türkçe) görsün
    if (/bot|crawl|spider|slurp|mediapartners|adsbot|lighthouse|headless/i.test(navigator.userAgent)) return;
    // İlk açılış: önce konuma göre otomatik ayarla, olmazsa eskisi gibi sor
    detect().then((c) => {
      if (c) { lang = c; set(c); apply(); addGlobe(); const sel = document.getElementById('sLang'); if (sel) sel.value = c; }
      else { picker(true); lang = 'tr'; }
    });
  }
  window.GlasslyLang = { open: () => picker(false), get: () => lang };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
