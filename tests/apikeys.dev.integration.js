// node tests/apikeys.dev.integration.js (yalnızca yerel wrangler 8790 + sahte sağlayıcı; canlıda çalıştırma)
import assert from 'node:assert/strict';
const B = 'http://127.0.0.1:8790';
const req = async (path, token, method = 'GET', body) => {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const raw = await r.text(); let data; try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: r.status, data, raw, headers: r.headers };
};
const dev = (await req('/auth/login', null, 'POST', { email: 'dev@glassly.biz', password: 'Dev12345' })).data;
assert.equal(dev.user.role, 'gelistirici');
const msg = { model: 'glassly', messages: [{ role: 'user', content: 'Merhaba' }] };
const made = [];
const mk = async (b) => { const r = await req('/auth/api-keys', dev.token, 'POST', { name: 'dev test', ...b }); if (r.status === 201) made.push(r.data.item.id); return r; };
try {
  const unl = await mk({});
  assert.equal(unl.status, 201); assert.equal(unl.data.item.daily, null);
  const lim = await mk({ daily: 3, perMinute: 2, maxTokens: 100 });
  assert.equal(lim.status, 201); assert.equal(lim.data.item.daily, 3);
  assert.equal((await mk({ daily: -1 })).status, 400);
  assert.equal((await mk({ maxTokens: 9000 })).status, 400);
  const many = await mk({ daily: 5 }); assert.equal(many.status, 201, 'multiple active dev keys');
  // sınırsız anahtar: 30 hızlı istek
  const rs = []; for (let i = 0; i < 30; i++) rs.push(await req('/v1/chat/completions', unl.data.key, 'POST', msg));
  assert.equal(rs.filter(r => r.status === 200).length, 30, 'unlimited key');
  assert.equal((await req('/v1/chat/completions', unl.data.key, 'POST', { ...msg, max_tokens: 5000 })).status, 200);
  assert.equal((await req('/v1/chat/completions', unl.data.key, 'POST', { ...msg, max_tokens: 9000 })).status, 400);
  // sınırlı anahtar: dakikada 2 -> üçüncü 429; token sınırı 100
  assert.equal((await req('/v1/chat/completions', lim.data.key, 'POST', { ...msg, max_tokens: 101 })).status, 400);
  const par = await Promise.all(Array.from({ length: 6 }, () => req('/v1/chat/completions', lim.data.key, 'POST', msg)));
  assert.equal(par.filter(r => r.status === 200).length, 2, 'per-key minute limit atomic');
  // diğer anahtar etkilenmez
  assert.equal((await req('/v1/chat/completions', many.data.key, 'POST', msg)).status, 200);
  const list = await req('/auth/api-keys', dev.token);
  assert.equal(list.data.dev, true); assert.equal(list.raw.includes(lim.data.key), false);
  // sıradan kullanıcı sınırları değiştiremez
  const pw = 'Test-' + crypto.randomUUID();
  const u = (await req('/auth/register', null, 'POST', { name: 'U', email: `u-${crypto.randomUUID()}@example.com`, password: pw })).data;
  const uk = await req('/auth/api-keys', u.token, 'POST', { name: 'x', daily: 0, perMinute: 0, maxTokens: 8000 });
  assert.equal(uk.status, 201); assert.equal(uk.data.item.daily, 10); assert.equal(uk.data.item.maxTokens, 512);
  assert.equal((await req('/auth/api-keys', u.token, 'POST', { name: 'y' })).status, 409);
  assert.equal((await req('/v1/chat/completions', uk.data.key, 'POST', { ...msg, max_tokens: 600 })).status, 400);
  assert.equal((await req('/auth/me', u.token, 'DELETE', { password: pw })).status, 200);
  console.log('PASS: dev unlimited + custom per-key limits, multiple keys, user unchanged.');
} finally {
  for (const id of made) await req('/auth/api-keys/' + id, dev.token, 'DELETE');
}
