// Glassly bağlantıları (web): Gmail, Google Drive ve GitHub.
// Masaüstü uygulamasındaki bağlantıların sunucu karşılığıdır. Kimlik bilgileri D1'de AES-GCM ile şifrelenir.
// Okuma araçları doğrudan çalışır; yazma araçları (e-posta gönder, dosya oluştur, issue aç...) kullanıcı onayı bekler.

const G = 'https://www.googleapis.com/auth/';
// hafif: e-posta gönderme + Glassly'nin oluşturduğu Drive dosyaları (Google'ın doğrulama yükü düşük).
// tam: gelen kutusunu okuma ve tüm Drive dahil (Google doğrulaması gerekir).
const PROFILES = {
  hafif: [G + 'gmail.send', G + 'drive.file'],
  tam: [G + 'gmail.modify', G + 'drive'],
};
const GH_SCOPES = 'repo read:user';
const GH_UA = { 'user-agent': 'Glassly', accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };

const b64 = (bytes) => { let s = ''; const u = new Uint8Array(bytes); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const utf8b64 = (str) => b64(new TextEncoder().encode(str));
const b64url = (s) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => new TextDecoder().decode(unb64(String(s || '').replace(/-/g, '+').replace(/_/g, '/')));
const encHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${utf8b64(s)}?=`);
const stripHtml = (h) => String(h || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{3,}/g, '\n\n').trim();
const MAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export function createConnect(db, env) {
  const profile = () => (env.GLASSLY_GOOGLE_PROFILE === 'tam' ? 'tam' : 'hafif');
  const googleId = () => env.GLASSLY_GOOGLE_WEB_CLIENT_ID || '';
  const googleSecret = () => env.GLASSLY_GOOGLE_CLIENT_SECRET || '';
  const googleReady = () => !!(googleId() && googleSecret());
  const githubId = () => env.GLASSLY_GITHUB_CLIENT_ID || '';

  // ---------------------------------------------------------------- şifreleme
  let keyP;
  const cryptoKey = () => (keyP ||= crypto.subtle.digest('SHA-256', new TextEncoder().encode('glassly-conn|' + (env.GLASSLY_SECRET_KEY || env.GLASSLY_GOOGLE_CLIENT_SECRET || env.GLASSLY_DEVELOPER || 'glassly'))).then((h) => crypto.subtle.importKey('raw', h, 'AES-GCM', false, ['encrypt', 'decrypt'])));
  async function seal(obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(), new TextEncoder().encode(JSON.stringify(obj)));
    return b64(iv) + '.' + b64(ct);
  }
  async function open(s) {
    try {
      const [iv, ct] = String(s).split('.');
      return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await cryptoKey(), unb64(ct))));
    } catch { return null; }
  }
  const getConn = async (uid, kind) => { const r = await db.one('SELECT data FROM connections WHERE uid = ? AND kind = ?', uid, kind); return r ? open(r.data) : null; };
  const setConn = async (uid, kind, obj) => db.run('INSERT INTO connections (uid, kind, data, updated) VALUES (?, ?, ?, ?) ON CONFLICT(uid, kind) DO UPDATE SET data = excluded.data, updated = excluded.updated', uid, kind, await seal(obj), Date.now());
  const dropConn = (uid, kind) => db.run('DELETE FROM connections WHERE uid = ? AND kind = ?', uid, kind);

  // ---------------------------------------------------------------- durum
  const scopeHas = (g, x) => String(g?.scope || '').split(' ').includes(G + x);
  function googleCaps(g) {
    if (!g) return null;
    const full = scopeHas(g, 'gmail.modify');
    return { email: g.email || '', gmailSend: full || scopeHas(g, 'gmail.send'), gmailRead: full || scopeHas(g, 'gmail.readonly'), drive: scopeHas(g, 'drive') || scopeHas(g, 'drive.file'), driveFull: scopeHas(g, 'drive') };
  }
  async function status(uid) {
    const [g, gh] = await Promise.all([getConn(uid, 'google'), getConn(uid, 'github')]);
    return {
      google: { configured: googleReady(), profile: profile(), connected: googleCaps(g) },
      github: { deviceFlow: !!githubId(), connected: gh ? { login: gh.login || '' } : null },
    };
  }

  // ---------------------------------------------------------------- Google
  const redirectUri = (origin) => `${origin}/connect/google/callback`;
  async function googleStart(uid, origin) {
    if (!googleReady()) throw Object.assign(new Error('Google bağlantısı henüz kurulmamış. Geliştirici GLASSLY_GOOGLE_CLIENT_SECRET değerini eklemeli.'), { status: 503 });
    const state = b64url(b64(crypto.getRandomValues(new Uint8Array(24))));
    await db.run('DELETE FROM oauth_states WHERE exp < ?', Date.now());
    await db.run('INSERT INTO oauth_states (state, uid, kind, exp) VALUES (?, ?, ?, ?)', state, uid, 'google', Date.now() + 10 * 60e3);
    const q = new URLSearchParams({
      client_id: googleId(), redirect_uri: redirectUri(origin), response_type: 'code', state,
      scope: ['openid', 'email', ...PROFILES[profile()]].join(' '), access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'true',
    });
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + q;
  }
  async function googleCallback(url) {
    const state = url.searchParams.get('state') || ''; const code = url.searchParams.get('code');
    const row = await db.one('SELECT uid, exp FROM oauth_states WHERE state = ? AND kind = ?', state, 'google');
    if (row) await db.run('DELETE FROM oauth_states WHERE state = ?', state);
    if (!row || row.exp < Date.now()) throw new Error('Bağlantı isteği süresi doldu, tekrar dene.');
    if (!code) throw new Error(url.searchParams.get('error') || 'İzin verilmedi.');
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: googleId(), client_secret: googleSecret(), redirect_uri: redirectUri(url.origin), grant_type: 'authorization_code' }) });
    const tok = await r.json();
    if (!r.ok) throw new Error(tok.error_description || tok.error || 'Belirteç alınamadı.');
    let email = '';
    try { email = (await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: 'Bearer ' + tok.access_token } })).json()).email || ''; } catch { /* önemli değil */ }
    const prev = await getConn(row.uid, 'google');
    const refresh = tok.refresh_token || prev?.refresh_token;
    if (!refresh) throw new Error('Google yenileme izni vermedi. Tekrar bağlanmayı dene.');
    await setConn(row.uid, 'google', { refresh_token: refresh, scope: tok.scope || '', email, access: tok.access_token, exp: Date.now() + (tok.expires_in || 3600) * 1000 - 60e3 });
  }
  async function googleDisconnect(uid) {
    const g = await getConn(uid, 'google');
    await dropConn(uid, 'google');
    if (g?.refresh_token) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(g.refresh_token), { method: 'POST' }).catch(() => {});
  }
  async function googleToken(uid) {
    const g = await getConn(uid, 'google');
    if (!g) throw new Error('Google hesabı bağlı değil. Ayarlar → Bağlantılar bölümünden bağla.');
    if (g.access && g.exp > Date.now()) return g.access;
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ refresh_token: g.refresh_token, client_id: googleId(), client_secret: googleSecret(), grant_type: 'refresh_token' }) });
    const tok = await r.json();
    if (!r.ok) throw new Error('Google oturumu yenilenemedi, yeniden bağlan. (' + (tok.error || r.status) + ')');
    await setConn(uid, 'google', { ...g, access: tok.access_token, exp: Date.now() + (tok.expires_in || 3600) * 1000 - 60e3 });
    return tok.access_token;
  }
  async function gfetch(uid, url, opts = {}) {
    const r = await fetch(url, { ...opts, headers: { authorization: 'Bearer ' + (await googleToken(uid)), ...(opts.headers || {}) } });
    if (!r.ok) {
      const t = await r.text().catch(() => ''); let m = t; try { m = JSON.parse(t).error?.message || t; } catch { /* düz metin */ }
      throw new Error(`Google: ${r.status} ${String(m).slice(0, 300)}`);
    }
    return opts.raw ? r : r.status === 204 ? {} : r.json();
  }

  // ---------------------------------------------------------------- GitHub
  async function githubToken(uid, token) {
    const r = await fetch('https://api.github.com/user', { headers: { ...GH_UA, authorization: 'Bearer ' + token } });
    if (!r.ok) throw Object.assign(new Error('Belirteç geçersiz (' + r.status + ').'), { status: 400 });
    const me = await r.json();
    await setConn(uid, 'github', { token, login: me.login });
    return me.login;
  }
  async function githubDeviceStart(uid) {
    if (!githubId()) throw Object.assign(new Error('GitHub tek tık bağlantısı kurulmamış. Erişim belirteciyle bağlanabilirsin.'), { status: 503 });
    const r = await fetch('https://github.com/login/device/code', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: githubId(), scope: GH_SCOPES }) });
    const d = await r.json();
    if (!r.ok || !d.device_code) throw new Error('GitHub kodu alınamadı (' + (d.error_description || d.error || r.status) + ').');
    await db.run('DELETE FROM oauth_states WHERE exp < ?', Date.now());
    await db.run('DELETE FROM oauth_states WHERE uid = ? AND kind = ?', uid, 'github');
    await db.run('INSERT INTO oauth_states (state, uid, kind, exp) VALUES (?, ?, ?, ?)', d.device_code, uid, 'github', Date.now() + (d.expires_in || 900) * 1000);
    return { user_code: d.user_code, verification_uri: d.verification_uri || 'https://github.com/login/device', interval: Math.max(5, d.interval || 5) };
  }
  async function githubDevicePoll(uid) {
    const row = await db.one('SELECT state, exp FROM oauth_states WHERE uid = ? AND kind = ?', uid, 'github');
    if (!row || row.exp < Date.now()) return { state: 'expired' };
    const t = await (await fetch('https://github.com/login/oauth/access_token', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: githubId(), device_code: row.state, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) })).json();
    if (t.access_token) { const login = await githubToken(uid, t.access_token); await db.run('DELETE FROM oauth_states WHERE uid = ? AND kind = ?', uid, 'github'); return { state: 'done', login }; }
    if (t.error && t.error !== 'authorization_pending' && t.error !== 'slow_down') { await db.run('DELETE FROM oauth_states WHERE uid = ? AND kind = ?', uid, 'github'); return { state: 'error', message: t.error_description || t.error }; }
    return { state: 'pending' };
  }
  async function gh(uid, pathname, opts = {}) {
    const s = await getConn(uid, 'github');
    if (!s?.token) throw new Error('GitHub bağlı değil. Ayarlar → Bağlantılar bölümünden bağla.');
    const r = await fetch('https://api.github.com' + pathname, { ...opts, headers: { ...GH_UA, authorization: 'Bearer ' + s.token, ...(opts.body ? { 'content-type': 'application/json' } : {}) } });
    if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error(`GitHub: ${r.status} ${t.slice(0, 300)}`); }
    return r.status === 204 ? {} : r.json();
  }

  // ---------------------------------------------------------------- araçlar
  // write: true olan araçlar önce kullanıcıdan onay ister (describe → onay kartı)
  async function tools(uid) {
    const [g, gh_] = await Promise.all([getConn(uid, 'google'), getConn(uid, 'github')]);
    const caps = googleCaps(g);
    const T = [];
    const add = (name, description, args, required, run, describe) => T.push({ name, description, args, required, run, describe, write: !!describe });
    const GM = 'https://gmail.googleapis.com/gmail/v1/users/me';
    const DR = 'https://www.googleapis.com/drive/v3';
    const hdrs = (d) => Object.fromEntries((d.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));

    if (caps?.gmailRead) {
      add('gmail_search', 'Gmail kutusunda e-posta arar (Gmail sözdizimi: from:, subject:, is:unread, newer_than:7d). Kimden, konu, tarih ve özet döndürür.',
        { query: 'Gmail arama sorgusu (boşsa gelen kutusu)', max: 'En fazla sonuç sayısı (varsayılan 8)' }, [],
        async ({ query = 'in:inbox', max = 8 }) => {
          const list = await gfetch(uid, `${GM}/messages?${new URLSearchParams({ q: String(query), maxResults: String(Math.min(Number(max) || 8, 15)) })}`);
          const out = await Promise.all((list.messages || []).map(async (m) => {
            const d = await gfetch(uid, `${GM}/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
            const h = hdrs(d); return { id: d.id, from: h.from, subject: h.subject, date: h.date, unread: (d.labelIds || []).includes('UNREAD'), snippet: d.snippet };
          }));
          return out.length ? out : 'Sonuç yok.';
        });
      add('gmail_read', 'Bir e-postanın tamamını okur.', { id: 'Mesaj kimliği (gmail_search sonucundaki id)' }, ['id'],
        async ({ id }) => {
          const d = await gfetch(uid, `${GM}/messages/${encodeURIComponent(id)}?format=full`);
          const h = hdrs(d); let text = '', html = ''; const files = [];
          const walk = (p) => { if (!p) return; if (p.filename) files.push(p.filename); if (p.mimeType === 'text/plain' && p.body?.data) text += fromB64url(p.body.data); else if (p.mimeType === 'text/html' && p.body?.data) html += fromB64url(p.body.data); (p.parts || []).forEach(walk); };
          walk(d.payload);
          return { from: h.from, to: h.to, subject: h.subject, date: h.date, body: (text || stripHtml(html)).slice(0, 8000), attachments: files };
        });
    }
    if (caps?.gmailSend) {
      add('gmail_send', 'E-posta gönderir (kullanıcının Gmail hesabından). Göndermeden önce kullanıcıdan onay alınır. Gövdeyi sen, kullanıcının isteğine göre yaz.',
        { to: 'Alıcı e-posta adres(ler)i, virgülle', subject: 'Konu', body: 'Düz metin gövde', cc: 'Bilgi (isteğe bağlı)' }, ['to', 'body'],
        async (a) => {
          const head = [`To: ${a.to}`, a.cc && `Cc: ${a.cc}`, `Subject: ${encHeader(a.subject || '')}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64'].filter(Boolean);
          const lines = [...head, '', utf8b64(a.body).replace(/.{76}/g, '$&\r\n')];
          const r = await gfetch(uid, `${GM}/messages/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ raw: b64url(utf8b64(lines.join('\r\n'))) }) });
          return { done: 'E-posta gönderildi.' , id: r.id };
        },
        (a) => {
          const list = String(a.to || '').split(',').map((s) => s.trim()).filter(Boolean);
          if (!list.length || list.length > 10 || !list.every((x) => MAIL_RE.test(x))) throw new Error('Alıcı adresi geçersiz.');
          if (a.cc && !String(a.cc).split(',').map((s) => s.trim()).filter(Boolean).every((x) => MAIL_RE.test(x))) throw new Error('Bilgi adresi geçersiz.');
          if (/[\r\n]/.test(String(a.subject || '')) || /[\r\n]/.test(String(a.to)) || /[\r\n]/.test(String(a.cc || ''))) throw new Error('Geçersiz karakter.');
          return { title: 'E-posta gönderilsin mi?', fields: [['Kime', list.join(', ')], a.cc && ['Bilgi', a.cc], ['Konu', a.subject || '(konu yok)']].filter(Boolean), text: String(a.body || ''), okLabel: 'Gönder' };
        });
    }
    if (caps?.drive) {
      add('drive_search', 'Google Drive\'da dosya arar (ad veya içerik). Kimlik, ad, tür, tarih ve bağlantı döndürür.', { query: 'Aranacak kelime(ler); boşsa son değişenler', max: 'En fazla sonuç (varsayılan 10)' }, [],
        async ({ query = '', max = 10 }) => {
          const qq = String(query).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
          const q = ['trashed = false', qq && `(name contains '${qq}' or fullText contains '${qq}')`].filter(Boolean).join(' and ');
          const p = new URLSearchParams({ q, pageSize: String(Math.min(Number(max) || 10, 25)), fields: 'files(id,name,mimeType,modifiedTime,webViewLink)' });
          if (!qq) p.set('orderBy', 'modifiedTime desc');
          const r = await gfetch(uid, `${DR}/files?${p}`);
          return r.files?.length ? r.files : 'Sonuç yok.';
        });
      add('drive_read', 'Drive dosyasını metin olarak okur (Dokümanlar, E-Tablolar, Sunular, metin dosyaları).', { id: 'Dosya kimliği' }, ['id'],
        async ({ id }) => {
          const meta = await gfetch(uid, `${DR}/files/${encodeURIComponent(id)}?fields=id,name,mimeType`);
          const exp = { 'application/vnd.google-apps.document': 'text/plain', 'application/vnd.google-apps.spreadsheet': 'text/csv', 'application/vnd.google-apps.presentation': 'text/plain' }[meta.mimeType];
          let r;
          if (exp) r = await gfetch(uid, `${DR}/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(exp)}`, { raw: true });
          else if (/^text\/|json|xml|csv|markdown|javascript/.test(meta.mimeType)) r = await gfetch(uid, `${DR}/files/${encodeURIComponent(id)}?alt=media`, { raw: true });
          else return { name: meta.name, note: 'Bu dosya türü metin olarak okunamıyor.' };
          return { name: meta.name, content: (await r.text()).slice(0, 12000) };
        });
      add('drive_create', 'Drive\'a yeni bir metin dosyası ya da Google Dokümanı oluşturur. Kullanıcıdan onay alınır.', { name: 'Dosya adı', content: 'İçerik (düz metin)', as_doc: 'true ise Google Dokümanı olarak oluştur' }, ['name', 'content'],
        async ({ name, content, as_doc }) => {
          const boundary = 'glassly' + crypto.randomUUID().replace(/-/g, '');
          const meta = { name, ...(as_doc === true || as_doc === 'true' ? { mimeType: 'application/vnd.google-apps.document' } : {}) };
          const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
          const r = await gfetch(uid, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body });
          return { done: 'Drive\'a kaydedildi.', link: r.webViewLink };
        },
        (a) => ({ title: 'Drive\'a dosya oluşturulsun mu?', fields: [['Ad', String(a.name || '').slice(0, 200)], ['Tür', a.as_doc === true || a.as_doc === 'true' ? 'Google Dokümanı' : 'Metin dosyası']], text: String(a.content || '').slice(0, 2000), okLabel: 'Oluştur' }));
    }
    if (gh_) {
      const REPO = /^[\w.-]+\/[\w.-]+$/;
      const need = (repo) => { if (!REPO.test(String(repo || ''))) throw new Error('Depo adı "sahip/ad" biçiminde olmalı.'); };
      add('github_repos', 'Kullanıcının GitHub depolarını listeler.', { max: 'En fazla depo (varsayılan 20)' }, [],
        async ({ max = 20 }) => (await gh(uid, `/user/repos?sort=updated&per_page=${Math.min(Number(max) || 20, 50)}`)).map((r) => ({ name: r.full_name, private: r.private, description: r.description, updated: r.updated_at, url: r.html_url })));
      add('github_search', 'GitHub\'da issue ve PR arar (repo:sahip/ad is:open is:pr author:@me ...).', { query: 'Arama sorgusu' }, ['query'],
        async ({ query }) => ((await gh(uid, `/search/issues?q=${encodeURIComponent(query)}&per_page=15`)).items || []).map((i) => ({ repo: i.repository_url.split('/repos/')[1], number: i.number, title: i.title, state: i.state, pr: !!i.pull_request, user: i.user?.login, url: i.html_url })));
      add('github_issue', 'Bir issue veya PR\'ın ayrıntısını ve son yorumlarını getirir.', { repo: 'sahip/ad', number: 'Numara' }, ['repo', 'number'],
        async ({ repo, number }) => {
          need(repo); const n = parseInt(number, 10);
          const i = await gh(uid, `/repos/${repo}/issues/${n}`); const c = await gh(uid, `/repos/${repo}/issues/${n}/comments?per_page=10`);
          return { title: i.title, state: i.state, user: i.user?.login, body: String(i.body || '').slice(0, 4000), comments: c.map((x) => ({ user: x.user?.login, body: String(x.body || '').slice(0, 1000) })) };
        });
      add('github_file', 'Depodaki dosyanın içeriğini ya da klasör listesini getirir.', { repo: 'sahip/ad', path: 'Dosya yolu (boşsa kök)', ref: 'Dal veya commit (isteğe bağlı)' }, ['repo'],
        async ({ repo, path: p = '', ref }) => {
          need(repo);
          const d = await gh(uid, `/repos/${repo}/contents/${String(p).split('/').map(encodeURIComponent).join('/')}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
          if (Array.isArray(d)) return d.map((x) => ({ name: x.name, type: x.type, path: x.path }));
          return { path: d.path, content: new TextDecoder().decode(unb64(String(d.content || '').replace(/\n/g, ''))).slice(0, 12000) };
        });
      add('github_create_issue', 'Depoda yeni issue açar. Kullanıcıdan onay alınır.', { repo: 'sahip/ad', title: 'Başlık', body: 'Açıklama' }, ['repo', 'title'],
        async ({ repo, title, body = '' }) => { const r = await gh(uid, `/repos/${repo}/issues`, { method: 'POST', body: JSON.stringify({ title, body }) }); return { done: `Issue #${r.number} açıldı.`, link: r.html_url }; },
        (a) => { need(a.repo); return { title: 'GitHub\'da issue açılsın mı?', fields: [['Depo', a.repo], ['Başlık', String(a.title || '').slice(0, 200)]], text: String(a.body || '').slice(0, 2000), okLabel: 'Aç' }; });
      add('github_comment', 'Bir issue veya PR\'a yorum yazar. Kullanıcıdan onay alınır.', { repo: 'sahip/ad', number: 'Numara', body: 'Yorum' }, ['repo', 'number', 'body'],
        async ({ repo, number, body }) => { const r = await gh(uid, `/repos/${repo}/issues/${parseInt(number, 10)}/comments`, { method: 'POST', body: JSON.stringify({ body }) }); return { done: 'Yorum gönderildi.', link: r.html_url }; },
        (a) => { need(a.repo); return { title: 'Yorum gönderilsin mi?', fields: [['Depo', a.repo], ['Numara', '#' + parseInt(a.number, 10)]], text: String(a.body || '').slice(0, 2000), okLabel: 'Gönder' }; });
    }
    return T;
  }

  // Planlayıcıya verilecek kısa araç listesi
  const specText = (T) => T.map((t) => `- ${t.name}${t.write ? ' (yazma; onay gerekir)' : ''}: ${t.description} Bağımsız değişkenler: ${Object.entries(t.args).map(([k, v]) => `${k} (${v})`).join('; ')}.`).join('\n');
  // Model çıktısındaki bağımsız değişkenleri temizle
  function cleanArgs(tool, raw) {
    const out = {};
    for (const k of Object.keys(tool.args)) {
      const v = raw?.[k];
      if (typeof v === 'string') out[k] = v.slice(0, 20000);
      else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    }
    for (const k of tool.required) if (out[k] === undefined || out[k] === '') throw new Error(`Eksik bilgi: ${k}`);
    return out;
  }

  // ---------------------------------------------------------------- bekleyen eylemler
  async function propose(uid, tool, args) {
    const d = tool.describe(args);
    const id = crypto.randomUUID();
    await db.run('INSERT INTO pending_actions (id, uid, tool, args, status, exp, created) VALUES (?, ?, ?, ?, ?, ?, ?)', id, uid, tool.name, JSON.stringify(args), 'pending', Date.now() + 30 * 60e3, Date.now());
    return { id, ...d, state: 'pending' };
  }
  async function actionStates(uid, ids) {
    if (!ids.length) return {};
    const rows = await db.all(`SELECT id, status, result FROM pending_actions WHERE uid = ? AND id IN (${ids.map(() => '?').join(',')})`, uid, ...ids);
    return Object.fromEntries(rows.map((r) => [r.id, { state: r.status, result: r.result ? JSON.parse(r.result) : null }]));
  }
  async function decide(uid, id, approve) {
    const row = await db.one('SELECT * FROM pending_actions WHERE id = ? AND uid = ?', id, uid);
    if (!row) throw Object.assign(new Error('Eylem bulunamadı.'), { status: 404 });
    if (row.status !== 'pending') return { state: row.status, result: row.result ? JSON.parse(row.result) : null };
    // Çifte tıklamaya karşı: yalnızca ilk karar işlenir
    const claim = await db.run('UPDATE pending_actions SET status = ? WHERE id = ? AND status = ?', approve ? 'running' : 'cancelled', id, 'pending');
    if (!claim.meta?.changes) return { state: 'running' };
    if (!approve) return { state: 'cancelled' };
    if (row.exp < Date.now()) { await db.run('UPDATE pending_actions SET status = ? WHERE id = ?', 'expired', id); return { state: 'expired' }; }
    const tool = (await tools(uid)).find((t) => t.name === row.tool && t.write);
    try {
      if (!tool) throw new Error('Bu bağlantı artık açık değil.');
      const result = await tool.run(JSON.parse(row.args));
      await db.run('UPDATE pending_actions SET status = ?, result = ? WHERE id = ?', 'done', JSON.stringify(result), id);
      return { state: 'done', result };
    } catch (e) {
      const result = { error: String(e.message).slice(0, 300) };
      await db.run('UPDATE pending_actions SET status = ?, result = ? WHERE id = ?', 'error', JSON.stringify(result), id);
      return { state: 'error', result };
    }
  }

  const wipe = (uid) => db.batch([['DELETE FROM connections WHERE uid = ?', uid], ['DELETE FROM oauth_states WHERE uid = ?', uid], ['DELETE FROM pending_actions WHERE uid = ?', uid]]);

  return { status, googleStart, googleCallback, googleDisconnect, githubToken, githubDeviceStart, githubDevicePoll, githubDisconnect: (uid) => dropConn(uid, 'github'), tools, specText, cleanArgs, propose, actionStates, decide, wipe };
}
