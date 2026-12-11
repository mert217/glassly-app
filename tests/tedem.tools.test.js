// TEDEM sohbet araçları: sahte bir OBS sunucusuna karşı uçtan uca deneme.
// Ağa çıkılmaz; global fetch taklit edilir.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTedem } from '../src/tedem.js';

const HOMEWORK = [
  { id: '101', title: 'Türev alma alıştırmaları', lesson: 'Matematik', teaNameSurname: 'Gizem Yiğit', startDate: '08.12.2026', endDate: '10.12.2026 23:59', statusName: 'Devam ediyor' },
  { id: '102', title: 'Paragraf testi', lesson: 'Türkçe', teaNameSurname: 'Ali Veli', startDate: '01.12.2026', endDate: '05.12.2026 23:59', statusName: 'Teslim edildi' },
];
// Sınav listesi ilk aday yolda değil: keşif sırasının çalıştığını gösterir
const EXAMS = [
  { id: '7', examName: 'Fen Bilgisi Yazılı Sınavı', lessonName: 'Fen Bilgisi', teacherName: 'Gözde Haramankaya', examDate: '17.12.2026', examTime: '09:30', duration: '40', classroom: 'A-201', subjects: 'Madde ve ısı' },
  { id: '9', examName: 'Matematik Yazılı Sınavı', lessonName: 'Matematik', teacherName: 'Gizem Yiğit', examDate: '10.12.2026', examTime: '10:00', duration: '40' },
];

function resp(body, { status = 200, type = 'application/json', cookies = [] } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300, status,
    headers: {
      get: (k) => (String(k).toLowerCase() === 'set-cookie' ? (cookies.join(', ') || null) : String(k).toLowerCase() === 'content-type' ? type : null),
      getSetCookie: () => cookies,
    },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

function installFakeOBS({ deneme = false } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const p = u.pathname;
    calls.push({ path: p, method: init.method || 'GET', query: u.search, body: String(init.body || '') });
    if (p === '/require/class/login.php') return resp({ success: true }, { cookies: ['OBSID=abc; path=/'] });
    if (!/OBSID=abc/.test(init.headers?.cookie || '')) return resp({ error: 'oturum yok' }, { status: 401 });
    if (p === '/require/menuLoader.php') {
      return resp('<script>window.obsNavData = {"base":"pages/student","menu":[{"name":"Ödevler","url":"/obsapi/homework/getHomeworkList"},{"name":"Sınavlar","url":"/obsapi/exam/getExamList"},{"name":"Ders Programı","url":"/obsapi/schedule/getWeekly"}]};</script>', { type: 'text/html' });
    }
    if (p === '/obsapi/homework/getHomeworkList') return resp(HOMEWORK);
    if (p === '/obsapi/homework/getHomeworkDetail') {
      const id = u.searchParams.get('id');
      const desc = id === '101' ? 'Kitap sayfa 42-45 arası sorular' : 'Sayfa 10, paragraf testi';
      return resp({ data: { description: desc, teacherComment: 'Özenli yap', konuAd: 'Türev', attachFiles: [{ fileName: 'test.pdf', fileId: '9' }] } });
    }
    if (deneme && p === '/pages/student/require/examDashboard.php') {
      if (!/request=getStudentExams/.test(String(init.body)) || !/examType=SBS/.test(String(init.body))) return resp({ error: 'istek' });
      return resp({
        kpi: { examCount: 2, avgPoint: '380.5', lastPoint: '402', maxPoint: '402', avgSuccess: 71 },
        lessonSuccess: [{ lesson: 'Matematik', successRate: 64 }, { lesson: 'Türkçe', successRate: 88 }],
        exams: [
          { examName: 'LGS Deneme 2', examDate: '12.12.2026', point: '402', net: '71.33', dogru: 75, yanlis: 11, questionCount: 90, SD: 3, GD: 120 },
          { examName: 'LGS Deneme 1', examDate: '28.11.2026', point: '359', net: '60.00', dogru: 66, yanlis: 18, questionCount: 90, SD: 7, GD: 340 },
        ],
      });
    }
    if (deneme && p === '/pages/student/require/studentGeneralList.php') {
      return resp({ data: { students: [{ dbsInfo: { list: [{ sinavAd: 'Tarama 1', sinavTarih: '05.12.2026', Puan: '88', D1: 5, D2: 3, Y1: 2, Y2: 1, SS1: 5, SS2: 5 }] } }] } });
    }
    if (p === '/obsapi/exam/getExamProgram') return resp({ data: EXAMS });          // gerçek uç
    if (p === '/obsapi/exam/getExamDetail') return resp({ data: { examName: 'Matematik Yazılı Sınavı', lessonName: 'Matematik', description: 'Türev ve limit', attachFiles: [{ fileName: 'konular.pdf', fileId: '3' }] } });
    if (p === '/obsapi/schedule/getWeekly') return resp({ data: [{ day: 'Pazartesi', lesson: 'Matematik' }] });
    return resp({ error: 'yok' }, { status: 404 });
  };
  return calls;
}

function fakeDB() {
  const conn = new Map();
  return {
    async one(q, ...a) {
      if (/FROM connections/.test(q)) {
        const kind = /'tedem'/.test(q) ? 'tedem' : a[1];
        const v = conn.get(a[0] + '|' + kind);
        return v ? { data: v } : null;
      }
      return null;
    },
    async all() { return []; },
    async run(q, ...a) {
      if (/INSERT INTO connections/.test(q)) {
        const kind = /'tedem'/.test(q) ? 'tedem' : a[1];
        const data = /'tedem'/.test(q) ? a[1] : a[2];
        conn.set(a[0] + '|' + kind, data);
      }
      if (/DELETE FROM connections/.test(q)) conn.delete(a[0] + '|' + a[1]);
      return { meta: { changes: 1 } };
    },
    async batch() { return []; },
    async setting() { return null; },
    async setSetting() {},
  };
}

test('TEDEM ödev, sınav ve menü bilgisini sohbete taşır', async (t) => {
  const calls = installFakeOBS();
  t.after(() => { delete globalThis.fetch; });

  const db = fakeDB();
  const tedem = createTedem(db, { GLASSLY_SECRET_KEY: 'test-anahtar', GLASSLY_TEDEM_HOSTS: 'example.com' });

  assert.equal((await tedem.chatTools('u1')).length, 0, 'bağlı değilken araç olmamalı');

  await tedem.login('u1', 'obs.example.com', '12345', 'sifre');
  const T = await tedem.chatTools('u1');
  const byName = Object.fromEntries(T.map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(byName).sort(), ['tedem_exam_detail', 'tedem_exams', 'tedem_homework', 'tedem_homework_detail', 'tedem_page', 'tedem_sections']);
  assert.equal(T.every((x) => x.write === false), true, 'hepsi salt okuma olmalı');

  // ödevler
  const hw = await byName.tedem_homework.run({});
  assert.equal(hw.count, 2);
  assert.equal(hw.homework[0].lesson, 'Matematik');
  assert.match(hw.homework[0].due, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal((await byName.tedem_homework.run({ ders: 'türkçe' })).count, 1);
  assert.equal((await byName.tedem_homework.run({ ogretmen: 'gizem' })).count, 1, 'öğretmen süzgeci');
  assert.equal((await byName.tedem_homework.run({ hafta: 'bu' })).count, 1, 'bu hafta süzgeci');
  const withDesc = await byName.tedem_homework.run({ ogretmen: 'gizem', hafta: 'bu', detay: 'evet' });
  assert.equal(withDesc.homework[0].id, '101');
  assert.match(withDesc.homework[0].description, /sayfa 42-45/i, 'ayrıntı açıklaması gelmeli');
  assert.equal(withDesc.homework[0].topic, 'Türev');

  const d = await byName.tedem_homework_detail.run({ id: '101' });
  assert.equal(d.topic, 'Türev');
  assert.equal(d.files[0].name, 'test.pdf');

  // sınavlar: menüdeki yol 404 veriyor, keşif doğru uca düşmeli
  const ex = await byName.tedem_exams.run({});
  assert.equal(ex.count, 2);
  assert.equal(ex.exams[0].lesson, 'Matematik', 'tarihe göre sıralanmalı');
  assert.match(ex.exams[0].at, /^2026-12-10T/);
  assert.equal(ex.exams[0].time, '10:00');
  assert.equal(ex.exams[1].room, 'A-201');
  assert.equal(ex.exams[1].topics, 'Madde ve ısı');
  assert.ok(calls.some((c) => c.path === '/obsapi/exam/getExamProgram'), 'çalışan yol denenmeli');

  // ders süzgeci
  const math = await byName.tedem_exams.run({ ders: 'matematik' });
  assert.equal(math.count, 1);

  // çalışan yol bağlantıda saklanır: ikinci çağrıda menüye dönülmez
  const menuCalls = calls.filter((c) => c.path === '/require/menuLoader.php').length;
  await byName.tedem_exams.run({});
  assert.equal(calls.filter((c) => c.path === '/require/menuLoader.php').length, menuCalls, 'önbelleklenen yol kullanılmalı');

  const ed = await byName.tedem_exam_detail.run({ id: '9' });
  assert.equal(ed.description, 'Türev ve limit');
  assert.equal(ed.files[0].name, 'konular.pdf');

  // menü ve sayfa
  const sec = await byName.tedem_sections.run({});
  assert.equal(sec.sections.find((s) => s.name === 'Sınavlar').path, '/obsapi/exam/getExamList');
  const pg = await byName.tedem_page.run({ path: '/obsapi/schedule/getWeekly', query: { hafta: '2' } });
  assert.equal(pg.data[0].lesson, 'Matematik');
  assert.equal(calls.at(-1).query, '?hafta=2');

  // izin verilmeyen yollar
  await assert.rejects(() => byName.tedem_page.run({ path: 'https://baska-site.com/x' }));
  await assert.rejects(() => byName.tedem_page.run({ path: '/obsapi/../../../etc/passwd' }));
});

test('"sınav" deneme sınavlarını getirir, ödev uçlarına gitmez', async (t) => {
  const calls = installFakeOBS({ deneme: true });
  t.after(() => { delete globalThis.fetch; });

  const tedem = createTedem(fakeDB(), { GLASSLY_SECRET_KEY: 'test-anahtar', GLASSLY_TEDEM_HOSTS: 'example.com' });
  await tedem.login('u1', 'obs.example.com', '12345', 'sifre');
  const T = Object.fromEntries((await tedem.chatTools('u1')).map((x) => [x.name, x]));

  assert.match(T.tedem_exams.description, /DENEME SINAV/);
  const r = await T.tedem_exams.run({});
  assert.equal(r.kind, 'deneme');
  assert.equal(r.summary.averagePoint, 380.5);
  assert.equal(r.summary.lastPoint, 402);
  assert.equal(r.exams.length, 2);
  assert.equal(r.exams[0].title, 'LGS Deneme 1', 'tarihe göre eskiden yeniye');
  assert.equal(r.exams[1].point, 402);
  assert.equal(r.exams[1].correct, 75);
  assert.equal(r.exams[1].classRank, 3);
  assert.equal(r.lessonSuccess.find((x) => x.lesson === 'Matematik').successPercent, 64);
  assert.equal(r.tarama[0].net, 7);
  assert.equal((await T.tedem_exams.run({ ders: 'türkçe' })).lessonSuccess.length, 1);

  const post = calls.find((c) => c.path === '/pages/student/require/examDashboard.php');
  assert.equal(post.method, 'POST');
  assert.ok(!calls.some((c) => /homework/i.test(c.path)), 'sınav sorusu ödev uçlarını çağırmamalı');
});
