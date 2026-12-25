import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createApp } from '../src/app.js';

const app = createApp({ viewerHtml: 'VIEWER', adminHtml: 'ADMIN', styleCss: '', viewerJs: '', adminJs: '', importJs: '' });
const A = '2020-01-01_200000_ba7816bf8f01.mp4', B = '2021-01-02_030405_0123456789ab.mp4';
const ORIGIN = 'https://clips.example';

function bucket() {                               // just enough of R2
  const m = new Map(); let v = 0;
  const wrap = (o, range) => {
    let start = 0, len = o.data.length;
    if (range) { if (range.offset >= len) throw new Error('range'); start = range.suffix ? Math.max(0, len - range.suffix) : range.offset; len = Math.min(range.length ?? Infinity, len - start); }
    const body = o.data.subarray(start, start + len);
    return { size: o.data.length, etag: o.etag, body, json: async () => JSON.parse(o.data.toString()) };
  };
  return {
    get: async (k, opts) => (m.has(k) ? wrap(m.get(k), opts?.range) : null),
    put: async (k, data, opts = {}) => {
      if (opts.onlyIf && m.get(k)?.etag !== opts.onlyIf.etagMatches) return null;
      m.set(k, { data: Buffer.from(typeof data === 'string' ? data : await new Response(data).arrayBuffer()), etag: String(++v), customMetadata: opts.customMetadata });
      return {};
    },
    delete: async (k) => { m.delete(k); },
    list: async ({ prefix, cursor }) => {          // pages of one, to prove that paging works
      const keys = [...m.keys()].filter((k) => k.startsWith(prefix)).sort(), i = Number(cursor || 0);
      return { objects: keys.slice(i, i + 1).map((key) => ({ key, size: m.get(key).data.length, customMetadata: m.get(key).customMetadata })), truncated: i + 1 < keys.length, cursor: String(i + 1) };
    },
  };
}
async function site(extra = {}) {
  const env = { CLIPS: bucket(), ADMIN_PASSWORD: 'a long enough password', ...extra };
  const call = (path, { method = 'GET', body, headers = {}, access } = {}) => app.fetch(new Request(ORIGIN + path, { method, body, headers: { Origin: ORIGIN, ...headers } }), env, access ? { access: {} } : {});
  const login = await call('/admin/api/login', { method: 'POST', body: JSON.stringify({ password: 'a long enough password' }) });
  const Cookie = (login.headers.get('Set-Cookie') || '').split(';')[0];
  const asAdmin = (path, o = {}) => call(path, { ...o, headers: { Cookie, ...o.headers } });
  const add = (name) => asAdmin(`/admin/api/clips/${name}?t=1577908800&w=1088&h=1088`, { method: 'PUT', body: '0123456789', headers: { 'Content-Length': '10' } });
  const visibility = (v) => asAdmin('/admin/api/settings', { method: 'PUT', body: JSON.stringify({ visibility: v }) });
  return { env, call, asAdmin, add, visibility, Cookie };
}

test('a new library is private until the owner changes it', async () => {
  const s = await site();
  assert.equal((await s.add(A)).status, 201);
  assert.equal((await s.call('/')).status, 302);
  assert.equal((await s.call('/api/library')).status, 403);
  assert.equal((await s.call('/clips/' + A)).status, 403);
  assert.equal((await s.asAdmin('/clips/' + A)).status, 200);
});

test('public shows clips, and never shows hidden ones', async () => {
  const s = await site(); await s.add(A); await s.add(B); await s.visibility('public');
  const names = async (r) => (await (await r).json()).clips.map((c) => c.name);
  assert.deepEqual(await names(s.call('/api/library')), [A, B]);
  await s.asAdmin(`/admin/api/clips/${B}/hidden`, { method: 'PUT' });
  assert.deepEqual(await names(s.call('/api/library')), [A]);
  assert.equal((await s.call('/clips/' + B)).status, 404);
  assert.equal((await s.asAdmin('/clips/' + B)).status, 200);
  await s.asAdmin(`/admin/api/clips/${B}/hidden`, { method: 'DELETE' });
  assert.equal((await s.call('/clips/' + B)).status, 200);
});

test('Cloudflare Access mode lets in only visitors that Access signed in', async () => {
  const s = await site(); await s.add(A); await s.visibility('access');
  assert.equal((await s.call('/')).status, 403);
  assert.equal((await s.call('/clips/' + A, { headers: { 'Cf-Access-Jwt-Assertion': 'forged' } })).status, 403);
  assert.equal((await s.call('/clips/' + A, { access: true })).status, 200);
  assert.equal((await s.call('/admin/api/library', { access: true })).status, 401);   // viewers are not admins
});

test('damaged settings fall back to private', async () => {
  const s = await site(); await s.add(A);
  for (const bad of ['{', '{"visibility":"everyone"}', '[]', 'null']) {
    await s.env.CLIPS.put('meta/state.json', bad);
    assert.equal((await s.call('/clips/' + A)).status, 403, bad);
  }
});

test('admin needs the right password, a real cookie and the same site', async () => {
  const s = await site();
  const login = (password) => s.call('/admin/api/login', { method: 'POST', body: JSON.stringify({ password }) });
  assert.equal((await login('wrong')).status, 401);
  assert.equal((await s.call('/admin/api/library')).status, 401);
  const forged = s.Cookie.replace(/\d+\./, `${Date.now() + 9e9}.`);
  assert.equal((await s.call('/admin/api/library', { headers: { Cookie: forged } })).status, 401);
  assert.equal((await s.asAdmin(`/admin/api/clips/${A}`, { method: 'DELETE', headers: { Origin: 'https://evil.example' } })).status, 403);
  const cookie = (await login('a long enough password')).headers.get('Set-Cookie');
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(cookie.includes(flag));
});

test('a made-up cookie cannot be used to test passwords', async () => {
  const s = await site(), expires = String(Date.now() + 9e9);
  const mac = createHmac('sha256', 'a long enough password').update('session:' + expires).digest('hex');
  assert.equal((await s.call('/admin/api/library', { headers: { Cookie: `sj_admin=${expires}.${mac}` } })).status, 401);
  await s.env.CLIPS.delete('meta/session.json');                               // no key, no session
  assert.equal((await s.asAdmin('/admin/api/library')).status, 401);
});

test('signing out ends every session, and only the owner can do it', async () => {
  const s = await site(), out = (o) => s.call('/admin/api/logout', { method: 'POST', ...o });
  assert.equal((await out()).status, 200);
  assert.equal((await s.asAdmin('/admin/api/library')).status, 200);
  assert.equal((await out({ headers: { Cookie: s.Cookie } })).status, 200);
  assert.equal((await s.asAdmin('/admin/api/library')).status, 401);
  assert.equal((await s.call('/admin/api/login', { method: 'POST', body: JSON.stringify({ password: 'a long enough password' }) })).status, 200);
  assert.equal((await s.asAdmin('/admin/api/library')).status, 401);
});

test('two devices can be signed in, and a new password signs both out', async () => {
  const s = await site();
  const second = (await s.call('/admin/api/login', { method: 'POST', body: JSON.stringify({ password: 'a long enough password' }) })).headers.get('Set-Cookie').split(';')[0];
  for (const Cookie of [s.Cookie, second]) assert.equal((await s.call('/admin/api/library', { headers: { Cookie } })).status, 200);
  s.env.ADMIN_PASSWORD = 'another long password';
  for (const Cookie of [s.Cookie, second]) assert.equal((await s.call('/admin/api/library', { headers: { Cookie } })).status, 401);
});

test('a missing, short or example password keeps admin shut', async () => {
  for (const ADMIN_PASSWORD of [undefined, '', 'short', 'change-me-to-12-or-more-characters']) {
    const s = await site({ ADMIN_PASSWORD });
    const r = await s.call('/admin/api/login', { method: 'POST', body: JSON.stringify({ password: ADMIN_PASSWORD }) });
    assert.equal(r.status, 503);
    assert.equal((await s.call('/admin/api/library')).status, 503);
  }
});

test('login is rate limited', async () => {
  const s = await site({ LOGIN_LIMIT: { limit: async () => ({ success: false }) } });
  assert.equal((await s.call('/admin/api/login', { method: 'POST', body: '{}' })).status, 429);
});

test('serves byte ranges, which phones need to play video', async () => {
  const s = await site(); await s.add(A);
  const get = async (Range) => { const r = await s.asAdmin('/clips/' + A, { headers: { Range } }); return [r.status, r.headers.get('Content-Range'), await r.text()]; };
  assert.deepEqual(await get('bytes=0-1'), [206, 'bytes 0-1/10', '01']);
  assert.deepEqual(await get('bytes=7-'), [206, 'bytes 7-9/10', '789']);
  assert.deepEqual(await get('bytes=-3'), [206, 'bytes 7-9/10', '789']);
  assert.equal((await get('bytes=5-99'))[1], 'bytes 5-9/10');
  assert.equal((await get('bytes=99-'))[0], 416);
});

test('refuses odd names and oversized clips', async () => {
  const s = await site();
  assert.equal((await s.add('..%2Fmeta%2Fstate.json')).status, 404);
  assert.equal((await s.add('holiday.mp4')).status, 404);
  const big = await s.asAdmin(`/admin/api/clips/${A}`, { method: 'PUT', body: 'x', headers: { 'Content-Length': '100000001' } });
  assert.equal(big.status, 413);
});
