// Routes, sign-in and storage. No dependencies.
// Everything lives in one R2 bucket: clips/<name> for videos, meta/state.json for settings, meta/session.json for the sign-in key.

const MAX_BYTES = 100 * 1000 * 1000;             // Cloudflare's request limit on the free plan
const SESSION_DAYS = 30;
const LIST_SECONDS = 60;                         // how long visitors may be shown a remembered clip list
const COOKIE = 'sj_admin';
const NAME = /^\d{4}-\d{2}-\d{2}_\d{6}_[0-9a-f]{12}\.(mp4|mov)$/;
const TYPES = { mp4: 'video/mp4', mov: 'video/quicktime' };
const VISIBILITY = ['private', 'access', 'public'];
const DEFAULTS = { title: 'My library', visibility: 'private', roundView: true, timeZone: '', hidden: [] };

const SECURITY = {
  'Strict-Transport-Security': 'max-age=15552000',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
const reply = (body, type, status = 200, extra = {}) =>
  new Response(body, { status, headers: { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY, ...extra } });
const json = (data, status = 200, extra) => reply(JSON.stringify(data), 'application/json', status, extra);
const fail = (error, status) => json({ error }, status);

/* ---------- Admin session: a signed cookie ----------
   The key is random and never leaves the bucket, so a made-up cookie cannot be used to test passwords.
   The password is mixed in, so changing it signs everyone out. Signing out replaces the key. */
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const passwordReady = (env) => typeof env.ADMIN_PASSWORD === 'string' && env.ADMIN_PASSWORD.length >= 12 && !env.ADMIN_PASSWORD.startsWith('change-me');

async function sign(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}
async function sessionKey(env) {
  const obj = await env.CLIPS.get('meta/session.json');
  const saved = obj ? await obj.json().catch(() => null) : null;
  return saved && typeof saved.key === 'string' && /^[0-9a-f]{64}$/.test(saved.key) ? saved.key : null;
}
async function newSessionKey(env) {
  const key = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.CLIPS.put('meta/session.json', JSON.stringify({ key }), { httpMetadata: { contentType: 'application/json' } });
  return key;
}
const signSession = (env, key, expires) => sign(key + env.ADMIN_PASSWORD, 'session:' + expires);
function same(a, b) {                            // compares without stopping at the first difference
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function isAdmin(req, env) {
  if (!passwordReady(env)) return false;
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([0-9a-f]{64})(?:;|$)`).exec(req.headers.get('Cookie') || '');
  if (!m || Number(m[1]) < Date.now()) return false;
  const key = await sessionKey(env);
  return !!key && same(m[2], await signSession(env, key, m[1]));
}
// One IPv6 connection comes with a huge block of addresses, so count the block and not the address.
function visitor(ip) {
  if (!ip) return 'unknown';
  if (!ip.includes(':')) return ip;
  const v4 = /:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (v4) return v4[1];
  const [left, right = []] = ip.split('::').map((s) => (s ? s.split(':') : []));
  const all = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return all.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':') + '::/64';
}
async function signIn(req, env) {
  if (!passwordReady(env)) return fail('Set ADMIN_PASSWORD (12 or more characters) on this Worker first.', 503);
  if (env.LOGIN_LIMIT) {
    const { success } = await env.LOGIN_LIMIT.limit({ key: visitor(req.headers.get('CF-Connecting-IP')) });
    if (!success) return fail('Too many tries. Wait a minute, then try again.', 429);
  }
  const body = await req.json().catch(() => null);
  const given = body && typeof body.password === 'string' ? body.password : '';
  const once = hex(crypto.getRandomValues(new Uint8Array(32)));      // hashes both, so the comparison says nothing about length
  if (!same(await sign(once, given), await sign(once, env.ADMIN_PASSWORD))) return fail('That password is not right.', 401);
  const key = await sessionKey(env) || await newSessionKey(env);
  const expires = String(Date.now() + SESSION_DAYS * 86400000);
  const cookie = `${COOKIE}=${expires}.${await signSession(env, key, expires)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`;
  return json({ ok: true }, 200, { 'Set-Cookie': cookie });
}

async function signOut(req, env) {               // only a signed-in owner can end the sessions, and it ends all of them
  if (await isAdmin(req, env)) await newSessionKey(env);
  // Clips stay in the browser for an hour, so ask it to drop them too.
  return json({ ok: true }, 200, { 'Clear-Site-Data': '"cache"', 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
}

/* ---------- Settings and hidden clips ---------- */
function tidy(raw) {                             // anything unexpected falls back to the private default
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    title: typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 60) : DEFAULTS.title,
    visibility: VISIBILITY.includes(s.visibility) ? s.visibility : DEFAULTS.visibility,
    roundView: s.roundView !== false,
    timeZone: validZone(s.timeZone) ? s.timeZone : '',
    hidden: Array.isArray(s.hidden) ? s.hidden.filter((n) => typeof n === 'string' && NAME.test(n)) : [],
  };
}
function validZone(z) {
  if (typeof z !== 'string' || !z) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; }
}
async function readState(env) {
  const obj = await env.CLIPS.get('meta/state.json');
  return { state: tidy(obj ? await obj.json().catch(() => null) : null), etag: obj ? obj.etag : null };
}
async function changeState(env, change) {        // re-reads and retries if another tab saved in between
  for (let i = 0; i < 5; i++) {
    const { state, etag } = await readState(env);
    const next = tidy(change(state));
    const opts = { httpMetadata: { contentType: 'application/json' } };
    if (etag) opts.onlyIf = { etagMatches: etag };
    if (await env.CLIPS.put('meta/state.json', JSON.stringify(next), opts)) return next;
  }
  throw new Error('Settings are busy. Try again.');
}

/* ---------- Clips ---------- */
async function listClips(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.CLIPS.list({ prefix: 'clips/', cursor, include: ['customMetadata'] });
    for (const o of page.objects) {
      const m = o.customMetadata || {};
      out.push({ name: o.key.slice(6), size: o.size, t: Number(m.t) || 0, w: Number(m.w) || 0, h: Number(m.h) || 0 });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}
async function serveClip(req, env, name) {
  let range;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('Range') || '');
  if (m && m[1]) {
    range = { offset: Number(m[1]) };
    if (m[2]) range.length = Number(m[2]) - range.offset + 1;
  } else if (m && m[2]) range = { suffix: Number(m[2]) };
  if (range && (range.length <= 0 || range.suffix === 0)) return fail('Bad range.', 416);
  let obj;
  try { obj = await env.CLIPS.get('clips/' + name, range ? { range } : undefined); } catch { return fail('Bad range.', 416); }
  if (!obj) return fail('No such clip.', 404);
  const headers = { ...SECURITY, 'Content-Type': TYPES[name.split('.').pop()], 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' };
  const body = req.method === 'HEAD' ? null : obj.body;
  if (!range) return new Response(body, { headers: { ...headers, 'Content-Length': String(obj.size) } });
  const start = range.suffix ? Math.max(0, obj.size - range.suffix) : range.offset;
  const length = Math.min(range.length ?? Infinity, obj.size - start);
  return new Response(body, { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${start + length - 1}/${obj.size}`, 'Content-Length': String(length) } });
}

/* ---------- Admin API ---------- */
async function admin(req, env, ctx, path, list) {
  if (path === 'library' && req.method === 'GET') {
    const { state } = await readState(env);
    const { hidden, ...settings } = state;
    const off = new Set(hidden);
    const clips = (await list.fresh(env)).map((c) => ({ ...c, hidden: off.has(c.name) }));
    return json({ settings, clips, accessSeen: !!ctx.access });
  }
  if (path === 'settings' && req.method === 'PUT') {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') return fail('Expected settings.', 400);
    if ('visibility' in body && !VISIBILITY.includes(body.visibility)) return fail('Unknown choice for who can watch.', 400);
    const allowed = Object.fromEntries(['title', 'visibility', 'roundView', 'timeZone'].filter((k) => k in body).map((k) => [k, body[k]]));
    const { hidden, ...settings } = await changeState(env, (s) => ({ ...s, ...allowed }));
    return json({ settings });
  }
  const m = /^clips\/([^/]+)(\/hidden)?$/.exec(path);
  if (m && NAME.test(m[1])) {
    const name = m[1];
    if (m[2] && (req.method === 'PUT' || req.method === 'DELETE')) {
      await changeState(env, (s) => ({ ...s, hidden: s.hidden.filter((n) => n !== name).concat(req.method === 'PUT' ? [name] : []) }));
      return json({ name, hidden: req.method === 'PUT' });
    }
    if (!m[2] && req.method === 'PUT') {
      const size = Number(req.headers.get('Content-Length'));
      if (!size || size > MAX_BYTES || !req.body) return fail('Each clip must be under 100 MB.', 413);
      const q = new URL(req.url).searchParams;
      const whole = (k) => String(Math.max(0, Math.floor(Number(q.get(k)) || 0)));
      await env.CLIPS.put('clips/' + name, req.body, {
        httpMetadata: { contentType: TYPES[name.split('.').pop()] },
        customMetadata: { t: whole('t'), w: whole('w'), h: whole('h') },
      });
      list.forget();
      return json({ name }, 201);
    }
    if (!m[2] && req.method === 'DELETE') { await env.CLIPS.delete('clips/' + name); list.forget(); return json({ removed: name }); }
  }
  return fail('Not found.', 404);
}

// Only a deployed site has a real host name. On your own computer it is localhost or an address.
const local = (host) => /^localhost$|\.localhost$|^[\d.]+$|^\[/.test(host);

export function createApp(files) {
  // Remembers the clip list for a short time, so a busy public library does not list the bucket on every visit.
  // Hidden clips and who can watch are never remembered: those are read again for every request.
  let kept = null;
  const list = {
    fresh: async (env) => { const clips = await listClips(env); kept = { clips, until: Date.now() + LIST_SECONDS * 1000 }; return clips; },
    recent: async (env) => (kept && Date.now() < kept.until ? kept.clips : list.fresh(env)),
    forget: () => { kept = null; },
  };
  const statics = {
    '/style.css': [files.styleCss, 'text/css; charset=utf-8'],
    '/viewer.js': [files.viewerJs, 'text/javascript; charset=utf-8'],
    '/admin.js': [files.adminJs, 'text/javascript; charset=utf-8'],
    '/import.js': [files.importJs, 'text/javascript; charset=utf-8'],
  };
  return {
    async fetch(req, env, ctx) {
      const url = new URL(req.url);
      const p = url.pathname;
      const read = req.method === 'GET' || req.method === 'HEAD';
      if (url.protocol === 'http:' && !local(url.hostname)) {
        if (!read) return fail('Open this site with https:// first.', 403);
        url.protocol = 'https:';
        return Response.redirect(url.href, 301);
      }
      if (!read && req.headers.get('Origin') !== url.origin) return fail('Cross-site request refused.', 403);

      // The page code holds no personal data, so it is served to anyone.
      if (read && Object.hasOwn(statics, p)) return reply(statics[p][0], statics[p][1], 200, { 'Cache-Control': 'no-cache' });
      if (read && (p === '/admin' || p === '/admin/')) return reply(files.adminHtml, 'text/html; charset=utf-8');
      if (p === '/admin/api/login' && req.method === 'POST') return signIn(req, env);
      if (p === '/admin/api/logout' && req.method === 'POST') return signOut(req, env);

      const signedIn = await isAdmin(req, env);
      if (p.startsWith('/admin/api/')) {
        if (!passwordReady(env)) return fail('Set ADMIN_PASSWORD (12 or more characters) on this Worker first.', 503);
        if (!signedIn) return fail('Sign in first.', 401);
        try { return await admin(req, env, ctx, p.slice(11), list); } catch (e) { console.error(e); return fail('Something went wrong. Try again.', 500); }
      }

      // Everything below is the library itself: check who can watch before answering.
      const { state } = await readState(env);
      const allowed = signedIn || state.visibility === 'public' || (state.visibility === 'access' && !!ctx.access);
      if (!allowed) {
        if (p === '/' && read && state.visibility === 'private') return Response.redirect(url.origin + '/admin', 302);
        return fail(state.visibility === 'access' ? 'Sign in through Cloudflare Access to watch.' : 'This library is private.', 403);
      }
      if (!read) return fail('Not found.', 404);
      if (p === '/') return reply(files.viewerHtml, 'text/html; charset=utf-8');
      if (p === '/manifest.webmanifest') {
        return reply(JSON.stringify({ name: state.title, short_name: state.title, start_url: '/', display: 'standalone', background_color: '#17181a', theme_color: '#17181a' }), 'application/manifest+json');
      }
      const off = new Set(state.hidden);
      if (p === '/api/library') {
        const clips = (await (signedIn ? list.fresh(env) : list.recent(env))).filter((c) => !off.has(c.name));
        return json({ title: state.title, roundView: state.roundView, timeZone: state.timeZone, clips: clips.map(({ size, ...c }) => c) });
      }
      const m = /^\/clips\/([^/]+)$/.exec(p);
      if (m && NAME.test(m[1]) && (signedIn || !off.has(m[1]))) return serveClip(req, env, m[1]);
      return fail('Not found.', 404);
    },
  };
}
