// Glassly TEDEM: okulun OBS panelini (TED Eskişehir Koleji) sunucu üzerinden okur.
// Tarayıcı doğrudan okul sunucusuna istek atamadığı için (CORS) oturum burada tutulur.
// Öğrenci giriş bilgileri D1'de AES-GCM ile şifrelenir; yalnızca ödev okumak için kullanılır.

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (bytes) => { let s = ''; const u = new Uint8Array(bytes); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const UA = { 'user-agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36 Glassly' };
const TIMEOUT = 15000;
const SCHOOLS = ['tedemkolejiobs.com'];
const CONTACT = 'ahmetmertevci@gmail.com';

const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });

export function createTedem(db, env) {
  // ---- şifreleme (bağlantılarla aynı yöntem, ayrı anahtar)
  let keyP;
  // Anahtar yoksa (depodaki sabit bir yazıdan türetmek yerine) hiç saklamayız.
  const cryptoKey = () => {
    const secret = env.GLASSLY_SECRET_KEY || env.GLASSLY_GOOGLE_CLIENT_SECRET;
    if (!secret) throw fail('Okul bağlantısı için sunucuda GLASSLY_SECRET_KEY tanımlı olmalı.', 500);
    return (keyP ||= crypto.subtle.digest('SHA-256', enc.encode('glassly-tedem|' + secret))
      .then((h) => crypto.subtle.importKey('raw', h, 'AES-GCM', false, ['encrypt', 'decrypt'])));
  };
  async function seal(obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(), enc.encode(JSON.stringify(obj)));
    return b64(iv) + '.' + b64(ct);
  }
  async function openConn(s) {
    await cryptoKey();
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
    const allowed = [...SCHOOLS, ...String(env.GLASSLY_TEDEM_HOSTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)];
    if (!allowed.some((d) => h === d || h.endsWith('.' + d))) throw fail('Bu okul henüz desteklenmiyor. Okulunuzu eklemek için ' + CONTACT + ' adresiyle iletişime geçebilirsiniz.', 403);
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
    const ok = !!(j && (j.success === true || j.success === 1 || j.result === true));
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
      assigned: dueOf(h.startDate ?? h.beginDate ?? h.verilisTarihi ?? h.createdDate ?? h.created),
      status: String(h.statusName ?? h.status ?? '').trim(),
      files: num(h.attachFileCount) || 0,
    };
  }

  const TZ = env.GLASSLY_TIMEZONE || 'Europe/Istanbul';
  // Bu haftanın pazartesi 00:00 – gelecek pazartesi 00:00 aralığı (okulun saat dilimine göre)
  function weekRange() {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    const dow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday] || 1;
    const today = Date.UTC(+p.year, +p.month - 1, +p.day);
    const start = today - (dow - 1) * 864e5;
    return { start, end: start + 7 * 864e5 };
  }
  const low = (s) => String(s || '').toLocaleLowerCase('tr');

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

  // ---------------------------------------------------------------- sınavlar
  // OBS'nin sınav ucu okula göre değişebiliyor: menüde "Sınav" bağlantısı varsa o,
  // yoksa bilinen aday yollar sırayla denenir ve çalışan yol bağlantıda saklanır.
  const EXAM_PATHS = [
    '/obsapi/exam/getExamList', '/obsapi/exam/getStudentExamList', '/obsapi/exam/getExamListByStudent',
    '/obsapi/sinav/getSinavList', '/obsapi/exam/getExamProgram', '/obsapi/examResult/getExamList',
    '/obsapi/exam/getExamCalendar', '/obsapi/student/getExamList',
  ];
  const EXAM_DETAIL_PATHS = [
    '/obsapi/exam/getExamDetail', '/obsapi/exam/getExamQuestions', '/obsapi/exam/getExamInformation',
    '/obsapi/exam/getExamDescription', '/obsapi/sinav/getSinavDetay',
  ];
  const pick = (o, keys) => {
    for (const k of keys) { const v = o?.[k]; if (v !== undefined && v !== null && String(v).trim() !== '') return v; }
    return '';
  };
  function normExam(e) {
    const date = String(pick(e, ['examDate', 'sinavTarihi', 'examDateTime', 'startDate', 'date']) || '').trim();
    const time = String(pick(e, ['examTime', 'saat', 'startTime', 'examHour']) || '').trim();
    return {
      id: String(pick(e, ['id', 'examId', 'sinavId', 'examID']) || ''),
      title: String(pick(e, ['examName', 'sinavAdi', 'title', 'name', 'examTypeName']) || '').trim() || 'Sınav',
      lesson: String(pick(e, ['lessonName', 'dersAdi', 'lesson', 'ders', 'branchName']) || '').trim(),
      teacher: String(pick(e, ['teacherName', 'teaNameSurname', 'ogretmenAdSoyad', 'teacher']) || '').trim(),
      at: dueOf(date) || (time ? dueOf(date + ' ' + time) : null),
      date, time,
      duration: String(pick(e, ['duration', 'sure', 'examDuration']) || '').trim(),
      room: String(pick(e, ['classroom', 'sinif', 'salon', 'place', 'examPlace']) || '').trim(),
      type: String(pick(e, ['examType', 'sinavTuru', 'type']) || '').trim(),
      topics: String(pick(e, ['subjects', 'konular', 'topic', 'konuAd', 'description', 'aciklama']) || '').trim().slice(0, 1200),
    };
  }

  async function exams(uid) {
    const c = await readConn(uid);
    const fetchList = async (p) => {
      if (!safePath(p)) return null;
      try {
        const r = await call(uid, p);
        if (r.status !== 200) return null;
        const j = await jsonOf(r);
        const list = Array.isArray(j) ? j : (j && (j.data || j.exams || j.list || j.sinavlar)) || null;
        if (!Array.isArray(list) || !list.length) return null;
        const items = list.map(normExam).filter((x) => x.title !== 'Sınav' || x.lesson || x.at);
        if (!items.length) return null;
        items.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
        return { source: p, count: items.length, exams: items.slice(0, 80) };
      } catch { return null; }
    };

    // Daha önce çalışan yol varsa doğrudan onu kullan
    if (c.examPath) {
      const hit = await fetchList(c.examPath);
      if (hit) return hit;
      c.examPath = '';
    }

    const paths = [];
    const addPath = (p) => { if (p && !paths.includes(p)) paths.push(p); };
    try {
      const m = await menu(uid);
      for (const s of m.sections) if (/s[ıi]nav|exam/i.test(`${s.name} ${s.path}`)) addPath(s.path);
    } catch { /* menü okunamadı, adaylarla devam */ }
    EXAM_PATHS.forEach(addPath);

    for (const p of paths) {
      const hit = await fetchList(p);
      if (!hit) continue;
      if (c.examPath !== p) { c.examPath = p; await set(uid, c).catch(() => {}); }
      return hit;
    }
    throw fail('Okul panelinde sınav listesi bulunamadı. Menüde "Sınavlar" bölümü yoksa okulun OBS sürümü farklı olabilir.', 404);
  }

  async function examDetail(uid, id) {
    if (!/^[\w-]{1,24}$/.test(String(id))) throw fail('Geçersiz sınav.');
    for (const p of EXAM_DETAIL_PATHS) {
      try {
        const r = await call(uid, `${p}?id=${encodeURIComponent(id)}`);
        if (r.status !== 200) continue;
        const j = await jsonOf(r);
        if (!j || j.error) continue;
        const d = j.data || j;
        const files = (Array.isArray(d.attachFiles) ? d.attachFiles : []).map((f) => ({ name: String(f.fileName || 'Dosya'), id: String(f.fileId || '') }));
        return {
          id: String(id),
          ...normExam(d),
          description: String(pick(d, ['description', 'aciklama', 'examDescription']) || '').trim().slice(0, 4000),
          teacherComment: String(pick(d, ['teacherComment', 'ogretmenYorumu', 'note']) || '').trim().slice(0, 1000),
          files,
        };
      } catch { /* sıradaki yol */ }
    }
    return { id: String(id), note: 'Bu sınav için ayrı bir ayrıntı sayfası yok; listedeki tarih, ders ve öğretmen bilgisi kullanılabilir.' };
  }

  // ---------------------------------------------------------------- deneme sınavları
  // Android uygulamasındaki "Sınavlar" ekranıyla aynı uçlar: examDashboard.php (SBS deneme sınavları)
  // ve studentGeneralList.php (tarama sınavları). Yol, bağlantıda saklı öğrenci/veli klasöründen gelir.
  async function postForm(uid, file, form) {
    const c = await readConn(uid);
    const dir = String(c.path || 'pages/student').replace(/^\/+|\/+$/g, '');
    if (!/^pages\/[\w-]+$/.test(dir)) throw fail('Okul yolu geçersiz.', 400);
    const r = await call(uid, `/${dir}/require/${file}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-requested-with': 'XMLHttpRequest' },
      body: new URLSearchParams(form).toString(),
    });
    if (r.status !== 200) return null;
    const j = await jsonOf(r);
    return j && typeof j === 'object' && !j.error ? j : null;
  }

  async function denemeExams(uid) {
    const ex = await postForm(uid, 'examDashboard.php', { request: 'getStudentExams', examType: 'SBS' });
    if (!ex) throw fail('Deneme sınavı bilgisi okul panelinden alınamadı.', 502);
    const g = (await postForm(uid, 'studentGeneralList.php', {
      request: 'getStudentGeneralList', studentList: '0', teacherInfo: '0', exams: '0', dbs: '2',
      attendance: '0', exam: '0', homework: '0', course1: '0', course2: '0', library: '0',
    }).catch(() => null)) || {};
    const st = ((g.data || {}).students || [{}])[0] || {};

    const denemeler = (Array.isArray(ex.exams) ? ex.exams : []).map((e) => ({
      title: String(e.examName || 'Deneme sınavı').trim(),
      date: String(e.examDate || '').trim(),
      at: dueOf(e.examDate),
      point: num(e.point), net: num(e.net),
      correct: num(e.dogru), wrong: num(e.yanlis), questions: num(e.questionCount),
      classRank: e.SD ?? null, generalRank: e.GD ?? null,
    })).sort((a, b) => String(a.at || '9').localeCompare(String(b.at || '9')));

    const k = ex.kpi || {};
    const tarama = (((st.dbsInfo || {}).list) || []).map((d) => {
      let D = 0, Y = 0, S = 0;
      for (let i = 1; i <= 10; i++) { D += +d['D' + i] || 0; Y += +d['Y' + i] || 0; S += +d['SS' + i] || 0; }
      return { title: String(d.sinavAd || 'Tarama sınavı').trim(), date: String(d.sinavTarih || '').trim(), point: num(d.Puan), correct: D, wrong: Y, questions: S, net: Math.round((D - Y / 3) * 100) / 100 };
    });
    return {
      kind: 'deneme',
      summary: { count: num(k.examCount) ?? denemeler.length, averagePoint: num(k.avgPoint), lastPoint: num(k.lastPoint), maxPoint: num(k.maxPoint), averageSuccessPercent: num(k.avgSuccess) },
      exams: denemeler.slice(-40),
      lessonSuccess: (Array.isArray(ex.lessonSuccess) ? ex.lessonSuccess : []).map((l) => ({ lesson: String(l.lesson || l.name || l.title || 'Ders'), successPercent: num(l.successRate ?? l.rate) })),
      tarama: tarama.slice(-30),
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
      'Öğrencinin TEDEM/OBS okul panelindeki ödev listesini getirir: ders, başlık, öğretmen, veriliş ve teslim tarihi, durum. Ödevlerle ilgili her soruda (özet, yapılmayanlar, yaklaşanlar, öğretmen ya da hafta süzgeci) önce bunu çağır. Sayfa/tablo/soru sayısı gibi ayrıntılar veya toplam isteniyorsa detay="evet" ver; o zaman her ödevin açıklaması da gelir.',
      { ders: 'İsteğe bağlı ders süzgeci, ör. Matematik', ogretmen: 'İsteğe bağlı öğretmen süzgeci, ör. Gizem', hafta: 'Yalnızca bu hafta verilenler için "bu"', detay: 'Açıklama ve konular da gelsin mi: "evet"' }, [],
      async ({ ders, ogretmen, hafta, detay } = {}) => {
        let list = await homework(uid);
        if (ders) list = list.filter((h) => low(`${h.lesson} ${h.title}`).includes(low(ders).trim()));
        if (ogretmen) list = list.filter((h) => low(h.teacher).includes(low(ogretmen).trim()));
        if (/^(bu|this|bu hafta)/i.test(String(hafta || '').trim())) {
          const { start, end } = weekRange();
          list = list.filter((h) => {
            const t = Date.parse(h.assigned || h.due || '');
            return Number.isFinite(t) && t >= start && t < end;
          });
        }
        const items = list.slice(0, 40);
        const wantDetail = /^(evet|true|1|var|olsun|isterim)$/i.test(String(detay || '').trim());
        if (!wantDetail) return { count: items.length, homework: items };

        const out = [];
        for (let i = 0; i < items.length && i < 15; i += 4) {
          const chunk = items.slice(i, i + 4);
          const got = await Promise.all(chunk.map(async (h) => {
            try {
              const d = await detail(uid, h.id);
              return { ...h, topic: d.topic, description: d.description, teacherComment: d.teacherComment };
            } catch { return h; }
          }));
          out.push(...got);
        }
        return { count: out.length, homework: out };
      });

    add('tedem_homework_detail',
      'Bir ödevin ayrıntısını getirir: açıklama, konu, öğretmen yorumu ve ek dosyalar.',
      { id: 'Ödev kimliği (tedem_homework sonucundaki id)' }, ['id'],
      async ({ id }) => detail(uid, id));

    add('tedem_exams',
      'Öğrencinin DENEME SINAVLARINI getirir: sınav adı, tarih, puan, net, doğru/yanlış, sınıf ve genel sıralama, ortalama/son/en yüksek puan, ders başarı oranları ve tarama sınavları. Kullanıcı "sınav", "deneme", "net", "puan", "sonuç" ya da "başarım" derse HER ZAMAN bunu çağır. Sınav için tedem_homework (ödev) çağırma, sınavı ödevle karıştırma.',
      { ders: 'İsteğe bağlı ders süzgeci, ör. Matematik (ders başarı oranlarını süzer)', ogretmen: 'Yalnızca yedek sınav takviminde: öğretmen süzgeci' }, [],
      async ({ ders, ogretmen } = {}) => {
        try {
          const r = await denemeExams(uid);
          if (ders) r.lessonSuccess = r.lessonSuccess.filter((x) => low(x.lesson).includes(low(ders).trim()));
          return r;
        } catch (e) {
          // Deneme ucu yoksa okulun yazılı sınav takvimine düş
          const r = await exams(uid);
          let list = r.exams;
          if (ders) list = list.filter((x) => low(`${x.lesson} ${x.title}`).includes(low(ders).trim()));
          if (ogretmen) list = list.filter((x) => low(x.teacher).includes(low(ogretmen).trim()));
          const now = Date.now();
          return { kind: 'takvim', count: list.length, upcoming: list.filter((x) => !x.at || new Date(x.at).getTime() >= now).length, exams: list };
        }
      });

    add('tedem_exam_detail',
      'Yalnızca tedem_exams yazılı sınav takvimi (kind: takvim) döndürdüyse: bir sınavın konuları, açıklaması ve öğretmen notu. Deneme sınavlarında ayrıntı sayfası yoktur.',
      { id: 'Sınav kimliği (tedem_exams sonucundaki id)' }, ['id'],
      async ({ id }) => examDetail(uid, id));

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

  return { login, logout: drop, status, homework, detail, exams, denemeExams, examDetail, chatTools };
}
