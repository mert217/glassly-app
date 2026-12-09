// Glassly TEDEM: okulun OBS panelini (TED Eskişehir Koleji) sunucu üzerinden okur.
// Tarayıcı doğrudan okul sunucusuna istek atamadığı için (CORS) oturum burada tutulur.
// Öğrenci giriş bilgileri D1'de AES-GCM ile şifrelenir; yalnızca ödev okumak için kullanılır.

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (bytes) => { let s = ''; const u = new Uint8Array(bytes); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const UA = { 'user-agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36 Glassly' };
const TIMEOUT = 15000;

const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });

export function createTedem(db, env) {
  // ---- şifreleme (bağlantılarla aynı yöntem, ayrı anahtar)
  let keyP;
  const cryptoKey = () => (keyP ||= crypto.subtle.digest('SHA-256', enc.encode('glassly-tedem|' + (env.GLASSLY_SECRET_KEY || env.GLASSLY_GOOGLE_CLIENT_SECRET || env.GLASSLY_DEVELOPER || 'glassly')))
    .then((h) => crypto.subtle.importKey('raw', h, 'AES-GCM', false, ['encrypt', 'decrypt'])));
  async function seal(obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(), enc.encode(JSON.stringify(obj)));
    return b64(iv) + '.' + b64(ct);
  }
  async function openConn(s) {
    try {
      const [iv, ct] = String(s).split('.');
      return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await cryptoKey(), unb64(ct))));
    } catch { return null; }
  }
  const get = async (uid) => { const r = await db.one("SELECT data FROM connections WHERE uid = ? AND kind = 'tedem'", uid); return r ? openConn(r.data) : null; };
  const set = async (uid, obj) => db.run("INSERT INTO connections (uid, kind, data, updated) VALUES (?, 'tedem', ?, ?) ON CONFLICT(uid, kind) DO UPDATE SET data = excluded.data, updated = excluded.updated", uid, await seal(obj), Date.now());
  const drop = (uid) => db.run("DELETE FROM connections WHERE uid = ? AND kind = 'tedem'", uid);

  function normBase(input) {
    let u = String(input || '').trim().replace(/\/+$/, '');
    if (!u) throw fail('Okul adresini yaz.');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    let url;
    try { url = new URL(u); } catch { throw fail('Geçerli bir okul adresi gir.'); }
    if (url.protocol !== 'https:') throw fail('Okul adresi https:// ile başlamalı.');
    const h = url.hostname.toLowerCase();
    if (!h.includes('.') || /^[\d.]+$/.test(h) || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) throw fail('Geçerli bir alan adı gir.');
    return url.origin;
  }

  const setCookies = (r) => {
    try { if (typeof r.headers.getSetCookie === 'function') return r.headers.getSetCookie(); } catch {}
    const raw = r.headers.get('set-cookie') || '';
    return raw ? raw.split(/,(?=[^;,]+=)/) : [];
  };
  function mergeCookies(jar, list) {
    const map = new Map((jar || []).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), c]; }));
    for (const c of list || []) {
      const first = String(c).split(';')[0].trim();
      const i = first.indexOf('=');
      if (i <= 0) continue;
      const name = first.slice(0, i), val = first.slice(i + 1);
      if (!val || /max-age\s*=\s*0/i.test(c)) map.delete(name); else map.set(name, first);
    }
    return [...map.values()];
  }
  const cookieHeader = (jar) => (jar || []).join('; ');

  async function getText(origin, path, c, init = {}) {
    const headers = { ...UA, ...(c && c.cookies?.length ? { cookie: cookieHeader(c.cookies) } : {}), ...(init.headers || {}) };
    const r = await fetch(origin + path, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
    return r;
  }
  async function jsonOf(r) {
    const t = await r.text();
    try { return JSON.parse(t); } catch { return null; }
  }
  function navObject(html) {
    const s = String(html || '');
    const i = s.indexOf('window.obsNavData');
    if (i < 0) return null;
    const start = s.indexOf('{', i);
    if (start < 0) return null;
    let depth = 0;
    for (let k = start; k < s.length; k++) {
      const ch = s[k];
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (!depth) { try { return JSON.parse(s.slice(start, k + 1)); } catch { return null; } } }
    }
    return null;
  }
  function navBase(html) {
    const o = navObject(html);
    return o ? String(o.base || '').replace(/^\/+|\/+$/g, '') : '';
  }

  async function login(uid, base, tc, pw) {
    const origin = normBase(base);
    const user = String(tc || '').trim(), pass = String(pw || '');
    if (!/^\d{5,15}$/.test(user)) throw fail('TC kimlik numarası 5–15 haneli olmalı.');
    if (!pass) throw fail('Şifre gerekli.');

    let r;
    try {
      r = await getText(origin, '/require/class/login.php', null, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ request: 'login', loginAs: 'standard', isRegister: '0', username: user, password: pass, newUser: '0' }).toString(),
      });
    } catch (e) { throw fail('Okul sunucusuna ulaşılamadı. Adresi kontrol et.', 503); }

    const jar = mergeCookies([], setCookies(r));
    const j = await jsonOf(r);
    const ok = !!(j && (j.success === true || j.success === 1 || j.result === true)) || /^(301|302|303)$/.test(String(r.status));
    if (!ok) {
      const msg = (j && (j.message || j.msg || j.error)) || 'Giriş başarısız. TC kimlik no ve şifreni kontrol et.';
      throw fail(String(msg).slice(0, 200), 401);
    }

    let path = 'pages/student';
    try {
      const m = await getText(origin, '/require/menuLoader.php', { cookies: jar });
      const detected = navBase(await m.text());
      if (detected) path = detected;
    } catch {}

    const conn = { origin, path, cookies: jar, tc: user, pw: pass, at: Date.now() };
    await set(uid, conn);
    return publicConn(conn);
  }

  const publicConn = (c) => ({ connected: true, base: c.origin, path: c.path, since: c.at });

  async function readConn(uid) {
    const c = await get(uid);
    if (!c) throw fail('Önce okul hesabına bağlan.', 401);
    return c;
  }

  // Okul oturumu düşerse bir kez yeniden giriş yapıp isteği tekrarlar.
  async function call(uid, path, init) {
    let c = await readConn(uid);
    const go = async (conn) => {
      const r = await getText(conn.origin, path, conn, init);
      const nc = mergeCookies(conn.cookies, setCookies(r));
      if (nc.join(';') !== (conn.cookies || []).join(';')) { conn.cookies = nc; await set(uid, conn); }
      return r;
    };
    let r = await go(c);
    if (r.status === 401 || r.status === 403 || (r.status >= 300 && r.status < 400)) {
      await login(uid, c.origin, c.tc, c.pw);
      c = await readConn(uid); r = await go(c);
    }
    return r;
  }

  async function status(uid) {
    const c = await get(uid);
    if (!c) return { connected: false };
    return publicConn(c);
  }

  const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
  function dueOf(s) {
    const m = /(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})(?:[ T](\d{1,2}):(\d{2}))?/.exec(String(s || ''));
    if (m) return new Date(+m[3], +m[2] - 1, +m[1], m[4] ? +m[4] : 23, m[5] ? +m[5] : 59).toISOString();
    const d = new Date(s); return isNaN(d.getTime()) ? null : d.toISOString();
  }
  function normHw(h) {
    return {
      id: String(h.id ?? h.homeworkId ?? ''),
      title: String(h.title ?? '').trim() || 'Ödev',
      lesson: String(h.lesson ?? h.lessonName ?? '').trim(),
      teacher: String(h.teaNameSurname ?? h.teacherName ?? '').trim(),
      due: dueOf(h.endDate ?? h.dueDate),
      status: String(h.statusName ?? h.status ?? '').trim(),
      files: num(h.attachFileCount) || 0,
    };
  }

  async function homework(uid) {
    const r = await call(uid, '/obsapi/homework/getHomeworkList');
    const j = await jsonOf(r);
    if (!j || j.error) throw fail('Ödevler alınamadı. Okul hesabına yeniden bağlanmayı dene.', 502);
    const list = Array.isArray(j) ? j : (j.data || []);
    return list.map(normHw).filter((h) => h.id);
  }

  async function detail(uid, id) {
    if (!/^[\w-]{1,20}$/.test(String(id))) throw fail('Geçersiz ödev.');
    const r = await call(uid, '/obsapi/homework/getHomeworkDetail?id=' + encodeURIComponent(id));
    const j = await jsonOf(r);
    if (!j || j.error) throw fail('Ödev ayrıntısı alınamadı.', 502);
    const d = j.data || j;
    return {
      id: String(id),
      description: String(d.description ?? '').trim(),
      teacherComment: String(d.teacherComment ?? '').trim(),
      topic: String(d.konuAd ?? '').trim(),
      files: (Array.isArray(d.attachFiles) ? d.attachFiles : []).map((f) => ({ name: String(f.fileName || 'Dosya'), id: String(f.fileId || ''), hash: String(f.fileHash || '') })),
    };
  }

  // ---------------------------------------------------------------- sohbet araçları (salt okuma)
  // Sohbette "ödevlerimi özetle", "sınavlarım ne zaman" gibi sorular bu araçlarla yanıtlanır.
  // Yalnızca okulun kendi alanındaki GET isteklerine izin verilir; yazma işlemi yapılmaz.
  const OK_PATH = [/^\/obsapi\/[\w\-/]+$/, /^\/pages\/[\w\-/]+$/, /^\/require\/[\w\-/]+\.php$/];
  const safePath = (p) => {
    const s = String(p || '');
    if (!s.startsWith('/') || s.includes('..') || s.includes('//') || s.length > 160) return false;
    return OK_PATH.some((r) => r.test(s));
  };

  async function menu(uid) {
    const r = await call(uid, '/require/menuLoader.php');
    const o = navObject(await r.text());
    if (!o) throw fail('Okul menüsü okunamadı.', 502);
    // Menüdeki bölüm bağlantılarını düz bir liste hâlinde ver (sınavlar, ders programı, notlar…)
    const items = [];
    const seen = new Set();
    const walk = (v, depth = 0) => {
      if (!v || depth > 6 || items.length > 200) return;
      if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
      if (typeof v !== 'object') return;
      const link = v.url || v.link || v.href || v.path || v.page || '';
      const name = v.name || v.title || v.text || v.label || '';
      if (link && name && !seen.has(link)) { seen.add(link); items.push({ name: String(name).slice(0, 80), path: String(link).slice(0, 160) }); }
      for (const k of Object.keys(v)) if (v[k] && typeof v[k] === 'object') walk(v[k], depth + 1);
    };
    walk(o);
    return { base: String(o.base || ''), sections: items };
  }

  async function page(uid, path, query) {
    if (!safePath(path)) throw fail('Bu adrese izin verilmiyor.', 400);
    let qs = '';
    if (query && typeof query === 'object') {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(query).slice(0, 10)) {
        if (!/^[\w.-]{1,30}$/.test(k)) continue;
        p.set(k, String(v).slice(0, 120));
      }
      qs = p.toString() ? '?' + p.toString() : '';
    }
    const r = await call(uid, path + qs, { headers: { accept: 'application/json, text/html;q=0.9, */*;q=0.8' } });
    if (r.status !== 200) throw fail('Okul sunucusu ' + r.status + ' döndürdü.', 502);
    const text = (await r.text()).slice(0, 24000);
    try { return JSON.parse(text); } catch { return { text }; }
  }

  // Bağlı değilse boş liste döner; sohbet planlayıcısına eklenir
  async function chatTools(uid) {
    const c = await get(uid);
    if (!c) return [];
    const T = [];
    const add = (name, description, args, required, run) => T.push({ name, description, args, required, run, write: false });

    add('tedem_homework',
      'Öğrencinin TEDEM/OBS okul panelindeki ödev listesini getirir: ders, başlık, öğretmen, teslim tarihi ve durum. Ödevlerle ilgili her soruda (özet, yapılmayanlar, yaklaşanlar) önce bunu çağır.',
      { ders: 'İsteğe bağlı ders süzgeci, ör. Matematik' }, [],
      async ({ ders } = {}) => {
        const all = await homework(uid);
        const f = String(ders || '').toLocaleLowerCase('tr').trim();
        const list = (f ? all.filter((h) => `${h.lesson} ${h.title}`.toLocaleLowerCase('tr').includes(f)) : all).slice(0, 60);
        return { count: list.length, homework: list };
      });

    add('tedem_homework_detail',
      'Bir ödevin ayrıntısını getirir: açıklama, konu, öğretmen yorumu ve ek dosyalar.',
      { id: 'Ödev kimliği (tedem_homework sonucundaki id)' }, ['id'],
      async ({ id }) => detail(uid, id));

    add('tedem_sections',
      'Okul panelindeki (OBS) bölümleri listeler: ödevler, sınavlar, ders programı, notlar gibi. Sınav ya da not bilgisi gerektiğinde önce bunu çağırıp doğru yolu bul.',
      {}, [],
      async () => menu(uid));

    add('tedem_page',
      'Okul panelindeki bir sayfayı okur (salt okuma). Yolu tedem_sections sonucundan al; ör. /obsapi/exam/getExamList. JSON dönerse olduğu gibi verilir.',
      { path: 'OBS yolu, ör. /obsapi/exam/getExamList', query: 'İsteğe bağlı sorgu parametreleri (nesne)' }, ['path'],
      async ({ path: p, query }) => page(uid, p, query));

    return T;
  }

  return { login, logout: drop, status, homework, detail, chatTools };
}
