import seed from './seed.json';
import adminHtml from './admin.html';
import art from './art.json';
import { productPage, homePage, missingPage, aboutPage, policyPage, invoicePage, orderPage, trackPage } from './page.js';

const DAY = 86400, now = () => Math.floor(Date.now() / 1000);
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'content-security-policy': "frame-ancestors 'none'", ...headers } });
class Fail extends Error { constructor(status, code) { super(code); this.status = status; } }
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const same = async (a, b) => { const e = new TextEncoder(), [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', e.encode(String(s))))); return crypto.subtle.timingSafeEqual(x, y); };

// ---------- database ----------
let ready = false; // tables only need checking once per running copy
async function prepare(env) {
  if (ready) return;
  await env.DB.batch([
    `CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id=1), email TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, setup TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS hits (k TEXT NOT NULL, at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS hits_k ON hits (k, at)`,
    `CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id=1), data TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, live INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, updated INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, created INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'new', product TEXT NOT NULL, qty INTEGER NOT NULL, total INTEGER NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, gov TEXT NOT NULL, addr TEXT NOT NULL, lang TEXT NOT NULL, note TEXT NOT NULL DEFAULT '')`,
  ].map(q => env.DB.prepare(q)));
  const cols = (await env.DB.prepare(`PRAGMA table_info(orders)`).all()).results.map(c => c.name);
  for (const c of ['extra', 'token']) if (!cols.includes(c)) await env.DB.prepare(`ALTER TABLE orders ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`).run().catch(() => {}); // another copy may have added it first
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, label TEXT NOT NULL, amount INTEGER NOT NULL)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS push (endpoint TEXT PRIMARY KEY, at INTEGER NOT NULL)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS keys (id TEXT PRIMARY KEY, data TEXT NOT NULL)`).run();
  // The settings row marks that the two starter drafts were already added, so deleted ones stay deleted.
  const first = await env.DB.prepare(`INSERT OR IGNORE INTO settings VALUES (1, '{}')`).run();
  if (first.meta.changes) await env.DB.batch(seed.map(p => env.DB.prepare(`INSERT OR IGNORE INTO products (slug, live, data, updated) VALUES (?, 0, ?, ?)`).bind(p.slug, JSON.stringify(p.data), now())));
  // Fuller text and photos for the two starter products, only where nobody has edited them since they were first set up.
  await env.DB.batch(seed.map(({ slug, data: { price, old, price2, ...text } }) => env.DB.prepare(`UPDATE products SET data=json_patch(data, ?), updated=? WHERE slug=? AND updated=1798538601`).bind(JSON.stringify(text), now(), slug)));
  ready = true;
}
const settings = async env => JSON.parse((await env.DB.prepare(`SELECT data FROM settings WHERE id=1`).first('data')) || '{}');
const product = r => r && { id: r.id, slug: r.slug, live: !!r.live, ...JSON.parse(r.data) };
async function limit(env, key, max, seconds) {
  const n = await env.DB.prepare(`SELECT COUNT(*) n FROM hits WHERE k=? AND at>?`).bind(key, now() - seconds).first('n');
  if (n >= max) throw new Fail(429, 'too_many');
}
const hit = (env, key) => env.DB.batch([env.DB.prepare(`INSERT INTO hits VALUES (?, ?)`).bind(key, now()), env.DB.prepare(`DELETE FROM hits WHERE at<?`).bind(now() - DAY)]);

// ---------- input cleaning ----------
const str = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
const two = (v, n) => ({ ar: str(v?.ar, n), en: str(v?.en, n) });
const int = (v, max) => Number.isInteger(v) && v > 0 && v <= max ? v : 0;
const rows = v => (Array.isArray(v) ? v : []).slice(0, 20).map(r => ({ t: two(r?.t, 200), d: two(r?.d, 1500) })).filter(r => r.t.ar || r.t.en || r.d.ar || r.d.en);
const IMG = /^[0-9a-f-]{36}\.(jpg|png|webp)$/, VID = /^[0-9a-f-]{36}\.(mp4|webm)$/;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };
const clean = d => ({
  name: two(d.name, 120), headline: two(d.headline, 160), short: two(d.short, 600),
  price: int(d.price, 1e7), old: int(d.old, 1e7), price2: int(d.price2, 1e7), cost: int(d.cost, 1e7), pack: int(d.pack, 1e7),
  theme: ['plum', 'green', 'black'].includes(d.theme) ? d.theme : 'black', art: ['wand', 'mask'].includes(d.art) ? d.art : '',
  images: (Array.isArray(d.images) ? d.images : []).filter(k => IMG.test(k)).slice(0, 8), video: VID.test(d.video) ? d.video : '',
  youtube: (str(d.youtube, 300).match(/(?:youtu\.be\/|v=|shorts\/|embed\/|^)([\w-]{11})(?![\w-])/) || [])[1] || '',
  facebook: /^https:\/\/(www\.|m\.|web\.)?(facebook\.com|fb\.watch)\/[^\s"<>]+$/.test(str(d.facebook, 400)) ? str(d.facebook, 400) : '',
  whyT: two(d.whyT, 160), why: rows(d.why), featT: two(d.featT, 160), feat: rows(d.feat), steps: rows(d.steps), specs: rows(d.specs), warn: rows(d.warn), faq: rows(d.faq), reviews: rows(d.reviews),
});
const media = d => [...(d?.images || []), ...(d?.video ? [d.video] : [])];
export const totalFor = (p, q) => p.price2 ? Math.floor(q / 2) * p.price2 + (q % 2) * p.price : q * p.price;
// fee is for Muscat, fee2 for the other governorates; null means it is confirmed with the customer
export const feeFor = (s, gov) => { const f = String(gov).includes('Muscat') ? s.fee : s.fee2 === undefined ? s.fee : s.fee2; return f ?? null; };
// what the shop pays the courier; the fee charged to the customer is used until the owner sets it
const shipFor = (s, gov) => (String(gov).includes('Muscat') ? s.ship : s.ship2) ?? feeFor(s, gov) ?? 0;
const join = items => items.length === 1 ? items[0].name : Object.fromEntries(['ar', 'en'].map(l => [l, items.map(i => `${i.name[l] || i.name.en || i.name.ar} × ${i.qty}`).join(' + ')]));
// Orders keep the cost of the day they were placed. Ones without a cost yet are filled in when it is first entered.
async function fillCosts(env, slug, cost, pack) {
  if (!cost) return;
  const l = (await env.DB.prepare(`SELECT id, extra FROM orders WHERE extra LIKE ?`).bind(`%"slug":"${slug}"%`).all()).results, w = [];
  for (const o of l) { const x = JSON.parse(o.extra); let hit = false; for (const i of x.items || []) if (i.slug === slug && i.cost == null) { i.cost = cost; i.pack = pack; hit = true; } if (hit) w.push(env.DB.prepare(`UPDATE orders SET extra=? WHERE id=?`).bind(JSON.stringify(x), o.id)); }
  if (w.length) await env.DB.batch(w);
}
const omanPhone = v => { const s = String(v ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '').replace(/^(00)?968(?=\d{8}$)/, ''); return /^[79]\d{7}$/.test(s) ? s : ''; };

// ---------- login ----------
const cookie = (token, age) => `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;
const readSid = req => (req.headers.get('cookie') || '').match(/(?:^|;\s*)sid=([0-9a-f]{64})/)?.[1];
async function loggedIn(req, env) { const t = readSid(req); return !!t && !!(await env.DB.prepare(`SELECT 1 x FROM sessions WHERE token=? AND expires>?`).bind(await sha(t), now()).first()); }
async function startSession(env) {
  const t = random();
  await env.DB.batch([env.DB.prepare(`DELETE FROM sessions WHERE expires<?`).bind(now()), env.DB.prepare(`INSERT INTO sessions VALUES (?, ?)`).bind(await sha(t), now() + 30 * DAY)]);
  return json({ ok: true }, 200, { 'set-cookie': cookie(t, 30 * DAY) });
}
// The browser stretches the password (PBKDF2) before sending; only a salted hash of that result is stored.
const isKey = k => /^[0-9a-f]{64}$/.test(k || '');

async function auth(path, req, env) {
  const ip = req.headers.get('cf-connecting-ip') || 'local', key = 'login:' + ip;
  const owner = await env.DB.prepare(`SELECT * FROM owner WHERE id=1`).first();
  if (path === 'state') return json({ in: await loggedIn(req, env), setup: !owner, email: (await loggedIn(req, env)) ? owner?.email : undefined });
  if (path === 'logout') { const t = readSid(req); if (t) await env.DB.prepare(`DELETE FROM sessions WHERE token=?`).bind(await sha(t)).run(); return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) }); }
  const b = await body(req), email = str(b.email, 200).toLowerCase();
  await limit(env, key, 8, 900);
  if (path === 'setup') {
    // Works once per setup code. Changing the SETUP_KEY secret allows a forgotten password to be replaced.
    const used = owner && owner.setup === await sha('setup:' + env.SETUP_KEY);
    if (!env.SETUP_KEY || used || !(await same(b.code || '', env.SETUP_KEY))) { await hit(env, key); throw new Fail(403, 'bad_code'); }
    if (!/^\S+@\S+\.\S+$/.test(email) || !isKey(b.key)) throw new Fail(400, 'bad_input');
    const salt = random();
    await env.DB.batch([env.DB.prepare(`INSERT OR REPLACE INTO owner VALUES (1, ?, ?, ?, ?)`).bind(email, salt, await sha(salt + b.key), await sha('setup:' + env.SETUP_KEY)), env.DB.prepare(`DELETE FROM sessions`)]);
    return startSession(env);
  }
  if (path === 'login') {
    const ok = owner && isKey(b.key) && await same(owner.hash, await sha(owner.salt + b.key)) && owner.email === email;
    if (!ok) { await hit(env, key); throw new Fail(401, 'bad_login'); }
    return startSession(env);
  }
  throw new Fail(404, 'not_found');
}
async function body(req) {
  if (Number(req.headers.get('content-length') || 0) > 300000) throw new Fail(413, 'too_big');
  const v = await req.json().catch(() => null); if (!v || typeof v !== 'object') throw new Fail(400, 'bad_input'); return v;
}

// ---------- owner API ----------
const STATUS = ['new', 'confirmed', 'shipped', 'delivered', 'returned', 'cancelled'];
const trackKey = async (id, token) => token ? (await sha(`track:${id}:${token}`)).slice(0, 24) : ''; // opens the customer's status page for one order
// Remembers when each step was reached, and what a return cost.
function moveTo(extra, from, to, created, ret) {
  const x = { ...extra, times: { new: created, ...extra.times } };
  if (from !== to) { const at = STATUS.indexOf(to); if (at < 4) for (const k of STATUS.slice(at + 1, 4)) delete x.times[k]; if (to !== 'new') x.times[to] = now(); }
  if (to !== 'returned') delete x.ret;
  else if (ret || !x.ret) x.ret = { paid: ret?.paid === true, refund: ret?.paid === true ? int(ret.refund, 1e8) : 0, ship: int(ret?.ship, 1e7), good: ret?.good !== false };
  return x;
}
async function admin(path, req, env) {
  if (!(await loggedIn(req, env))) throw new Fail(401, 'login');
  const [what, id] = path.split('/'), m = req.method, num = Number(id);
  if (what === 'orders') {
    if (m === 'POST' || m === 'PUT') {
      const b = await body(req), old = id ? await env.DB.prepare(`SELECT * FROM orders WHERE id=?`).bind(num).first() : null;
      if (id && !old) throw new Fail(404, 'not_found');
      const digits = String(b.phone ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '').replace(/^00/, ''), phone = omanPhone(b.phone) || digits;
      const name = str(b.name, 100), z = v => Number.isInteger(v) && v >= 0 && v <= 1e8 ? v : null, names = Object.fromEntries((await env.DB.prepare(`SELECT * FROM products`).all()).results.map(product).map(p => [p.slug, p.name]));
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 20).map(i => ({ slug: names[i?.slug] ? i.slug : '', name: names[i?.slug] || two(i?.name, 160), qty: int(i?.qty, 1000), amount: z(i?.amount), cost: z(i?.cost), pack: z(i?.pack) ?? 0 }));
      if (!name || !items.length || items.some(i => !i.qty || i.amount === null || !(i.name.ar || i.name.en)) || (digits && !/^([279]\d{7}|[1-9]\d{8,14})$/.test(phone)) || !STATUS.includes(b.status)) throw new Fail(400, 'bad_input');
      const fee = z(b.fee), extra = JSON.stringify({ ...(old?.extra ? JSON.parse(old.extra) : {}), landmark: str(b.landmark, 200), fee, items, ship: z(b.ship) ?? 0, source: ['web', 'whatsapp', 'facebook', 'other'].includes(b.source) ? b.source : 'other' }), created = Number.isInteger(b.created) && b.created > 1e9 && b.created < now() + DAY ? b.created : old?.created || now();
      const v = [created, b.status, JSON.stringify(join(items)), items.reduce((a, i) => a + i.qty, 0), items.reduce((a, i) => a + i.amount, 0) + (fee || 0), name, phone, str(b.gov, 80), str(b.addr, 400), b.lang === 'en' ? 'en' : 'ar', str(b.note, 1000), JSON.stringify(moveTo(JSON.parse(extra), old?.status || 'new', b.status, created))];
      if (old) await env.DB.prepare(`UPDATE orders SET created=?, status=?, product=?, qty=?, total=?, name=?, phone=?, gov=?, addr=?, lang=?, note=?, extra=? WHERE id=?`).bind(...v, num).run();
      else await env.DB.prepare(`INSERT INTO orders (created, status, product, qty, total, name, phone, gov, addr, lang, note, extra, token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...v, await sha(random())).run();
      return json({ ok: true });
    }
    if (m === 'GET') { const r = await env.DB.prepare(`SELECT * FROM orders ORDER BY id DESC LIMIT 500`).all(); return json(await Promise.all(r.results.map(async ({ token, extra, ...o }) => ({ ...o, track: await trackKey(o.id, token), product: JSON.parse(o.product), extra: extra ? JSON.parse(extra) : {} })))); }
    if (m === 'PATCH') { const b = await body(req); if (!STATUS.includes(b.status)) throw new Fail(400, 'bad_input'); const o = await env.DB.prepare(`SELECT status, created, total, extra FROM orders WHERE id=?`).bind(num).first(); if (!o) throw new Fail(404, 'not_found'); if (b.ret && int(b.ret.refund, 1e8) > o.total) throw new Fail(400, 'bad_refund'); const x = moveTo(o.extra ? JSON.parse(o.extra) : {}, o.status, b.status, o.created, b.status === 'returned' ? b.ret : null); await env.DB.prepare(`UPDATE orders SET status=?, note=?, extra=? WHERE id=?`).bind(b.status, str(b.note, 1000), JSON.stringify(x), num).run(); return json({ ok: true, extra: x }); }
    if (m === 'DELETE') { await env.DB.prepare(`DELETE FROM orders WHERE id=?`).bind(num).run(); return json({ ok: true }); }
  }
  if (what === 'products') {
    if (m === 'GET') return json((await env.DB.prepare(`SELECT * FROM products ORDER BY id`).all()).results.map(product));
    const before = id ? product(await env.DB.prepare(`SELECT * FROM products WHERE id=?`).bind(num).first()) : null;
    if (id && !before) throw new Fail(404, 'not_found');
    if (m === 'DELETE') { await env.DB.prepare(`DELETE FROM products WHERE id=?`).bind(num).run(); await Promise.all(media(before).map(k => env.MEDIA.delete(k))); return json({ ok: true }); }
    if (m === 'PATCH') { // prices and costs only, from the profit page
      const b = await body(req), { id: _, slug, live, ...d } = before; Object.assign(d, { price: int(b.price, 1e7), cost: int(b.cost, 1e7), pack: int(b.pack, 1e7) });
      if (live && !d.price) throw new Fail(400, 'need_price');
      await env.DB.prepare(`UPDATE products SET data=?, updated=? WHERE id=?`).bind(JSON.stringify(d), now(), num).run(); await fillCosts(env, slug, d.cost, d.pack);
      return json({ ...before, ...d });
    }
    if (m === 'PUT' || m === 'POST') {
      const b = await body(req), d = clean(b), live = b.live === true;
      if (!d.name.ar && !d.name.en) throw new Fail(400, 'need_name');
      if (live && !d.price) throw new Fail(400, 'need_price');
      if (live && !d.images.length && !d.art) throw new Fail(400, 'need_image');
      let slug = before?.slug;
      if (before) await env.DB.prepare(`UPDATE products SET live=?, data=?, updated=? WHERE id=?`).bind(+live, JSON.stringify(d), now(), num).run();
      else {
        slug = d.name.en.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'product';
        if (await env.DB.prepare(`SELECT 1 x FROM products WHERE slug=?`).bind(slug).first()) slug += '-' + random().slice(0, 5);
        await env.DB.prepare(`INSERT INTO products (slug, live, data, updated) VALUES (?, ?, ?, ?)`).bind(slug, +live, JSON.stringify(d), now()).run();
      }
      await fillCosts(env, slug, d.cost, d.pack);
      const keep = new Set(media(d)); await Promise.all(media(before).filter(k => !keep.has(k)).map(k => env.MEDIA.delete(k)));
      return json(product(await env.DB.prepare(`SELECT * FROM products WHERE slug=?`).bind(slug).first()));
    }
  }
  if (what === 'media' && m === 'POST') {
    const type = (req.headers.get('content-type') || '').split(';')[0], ext = TYPES[type], max = type.startsWith('video') ? 20e6 : 3e6, len = Number(req.headers.get('content-length'));
    if (!ext) throw new Fail(415, 'bad_type'); if (!len || len > max) throw new Fail(413, 'too_big');
    const key = crypto.randomUUID() + '.' + ext, data = await req.arrayBuffer(); if (data.byteLength > max) throw new Fail(413, 'too_big');
    await env.MEDIA.put(key, data); return json({ key });
  }
  if (what === 'report') {
    const u = new URL(req.url).searchParams, from = Number(u.get('from')) || 0, to = Number(u.get('to')) || now() + DAY;
    const [o, e] = await env.DB.batch([env.DB.prepare(`SELECT id, created, status, product, qty, total, name, phone, gov, extra FROM orders WHERE created>=? AND created<? ORDER BY id DESC`).bind(from, to), env.DB.prepare(`SELECT * FROM expenses WHERE at>=? AND at<? ORDER BY at DESC, id DESC`).bind(from, to)]);
    return json({ orders: o.results.map(x => ({ ...x, product: JSON.parse(x.product), extra: x.extra ? JSON.parse(x.extra) : {} })), expenses: e.results });
  }
  if (what === 'expenses') {
    if (m === 'POST') { const b = await body(req), amount = int(b.amount, 1e8), label = str(b.label, 200); if (!amount || !label || !Number.isInteger(b.at)) throw new Fail(400, 'bad_input'); await env.DB.prepare(`INSERT INTO expenses (at, label, amount) VALUES (?, ?, ?)`).bind(b.at, label, amount).run(); return json({ ok: true }); }
    if (m === 'DELETE') { await env.DB.prepare(`DELETE FROM expenses WHERE id=?`).bind(num).run(); return json({ ok: true }); }
  }
  if (what === 'push') {
    if (m === 'GET') return json({ key: (await vapid(env)).pub, devices: await env.DB.prepare(`SELECT COUNT(*) n FROM push`).first('n') });
    const b = await body(req);
    if (id === 'test') return json({ sent: await notify(env) });
    let u; try { u = new URL(b.endpoint); } catch { throw new Fail(400, 'bad_input'); }
    if (u.protocol !== 'https:' || !/(^fcm\.googleapis\.com|\.push\.apple\.com|\.notify\.windows\.com|\.push\.services\.mozilla\.com)$/.test(u.hostname)) throw new Fail(400, 'bad_input');
    if (m === 'POST') await env.DB.prepare(`INSERT OR REPLACE INTO push VALUES (?, ?)`).bind(u.href, now()).run();
    if (m === 'DELETE') await env.DB.prepare(`DELETE FROM push WHERE endpoint=?`).bind(u.href).run();
    return json({ ok: true });
  }
  if (what === 'settings') {
    if (m === 'GET') return json(await settings(env));
    if (m === 'PUT') {
      const b = await body(req), wa = str(b.whatsapp, 30).replace(/\D/g, '').replace(/^00/, '');
      if (wa && !/^([279]\d{7}|[1-9]\d{9,14})$/.test(wa)) throw new Fail(400, 'bad_wa');
      const s = { whatsapp: wa.length === 8 ? '968' + wa : wa, fee: b.fee === 0 ? 0 : int(b.fee, 1e6) || null, fee2: b.fee2 === 0 ? 0 : int(b.fee2, 1e6) || null, ship: b.ship === 0 ? 0 : int(b.ship, 1e6) || null, ship2: b.ship2 === 0 ? 0 : int(b.ship2, 1e6) || null, delivery: two(b.delivery, 200), time1: two(b.time1, 80), time2: two(b.time2, 80),
        legal: { name: str(b.legal?.name, 150), licence: str(b.legal?.licence, 60), cr: str(b.legal?.cr, 60), tax: str(b.legal?.tax, 60), address: two(b.legal?.address, 300), email: /^\S+@\S+\.\S+$/.test(str(b.legal?.email, 150)) ? str(b.legal.email, 150) : '', maroof: /^https:\/\/[^\s"<>]+$/.test(str(b.legal?.maroof, 300)) ? str(b.legal.maroof, 300) : '', reply: int(b.legal?.reply, 60) },
        policy: { returns: two(b.policy?.returns, 6000), privacy: two(b.policy?.privacy, 6000), terms: two(b.policy?.terms, 6000) },
        chat: { off: b.chat?.off === true, hi: two(b.chat?.hi, 160), q: [0, 1, 2].map(i => two(b.chat?.q?.[i], 80)) }, warranty: two(b.warranty, 600), used: two(b.used, 600), pixel: /^\d{8,20}$/.test(b.pixel) ? b.pixel : '', about: { name: two(b.about?.name, 120), text: two(b.about?.text, 4000), photo: IMG.test(b.about?.photo) ? b.about.photo : '' } };
      const oldPhoto = (await settings(env)).about?.photo;
      await env.DB.prepare(`UPDATE settings SET data=? WHERE id=1`).bind(JSON.stringify(s)).run(); if (oldPhoto && oldPhoto !== s.about.photo) await env.MEDIA.delete(oldPhoto); return json(s);
    }
  }
  throw new Fail(404, 'not_found');
}

// ---------- phone notifications (Web Push, no personal data in the message) ----------
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function vapid(env) {
  const read = async () => JSON.parse((await env.DB.prepare(`SELECT data FROM keys WHERE id='push'`).first('data')) || 'null');
  const old = await read(); if (old) return old;
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  await env.DB.prepare(`INSERT OR IGNORE INTO keys VALUES ('push', ?)`).bind(JSON.stringify({ pub: b64u(await crypto.subtle.exportKey('raw', k.publicKey)), jwk: await crypto.subtle.exportKey('jwk', k.privateKey) })).run();
  return read();
}
async function notify(env) {
  const list = (await env.DB.prepare(`SELECT endpoint FROM push`).all()).results; if (!list.length) return 0;
  const v = await vapid(env), key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']), enc = s => b64u(new TextEncoder().encode(JSON.stringify(s)));
  const sent = await Promise.all(list.map(async ({ endpoint }) => {
    try {
      const t = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: new URL(endpoint).origin, exp: now() + 43200, sub: 'https://www.facebook.com/ShanaSkinLab' });
      const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(t)));
      const r = await fetch(endpoint, { method: 'POST', headers: { authorization: `vapid t=${t}.${sig}, k=${v.pub}`, ttl: '86400', urgency: 'high' } });
      if (r.status === 404 || r.status === 410) await env.DB.prepare(`DELETE FROM push WHERE endpoint=?`).bind(endpoint).run();
      if (!r.ok) console.error(JSON.stringify({ push: r.status }));
      return r.ok;
    } catch (e) { console.error(JSON.stringify({ push: String(e) })); return false; }
  }));
  return sent.filter(Boolean).length;
}
const SW = `self.addEventListener('push',e=>e.waitUntil(self.registration.showNotification('Shana Skin Lab',{body:'New order / طلب جديد',tag:'order',renotify:true})));
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(clients.matchAll({type:'window'}).then(l=>{const c=l.find(x=>x.url.includes('/admin'));return c?c.focus():clients.openWindow('/admin')}))});`;

// ---------- public ----------
async function order(req, env, ctx) {
  const b = await body(req), key = 'order:' + (req.headers.get('cf-connecting-ip') || 'local');
  if (b.website) return json({ ok: true, id: 0 }); // hidden field that only bots fill in
  const name = str(b.name, 100), phone = omanPhone(b.phone), addr = str(b.addr, 400), gov = str(b.gov, 80), want = new Map((Array.isArray(b.items) ? b.items : [b]).slice(0, 20).map(i => [str(i?.slug, 80), int(i?.qty, 10)]));
  const live = new Map((await env.DB.prepare(`SELECT * FROM products WHERE live=1`).all()).results.map(product).map(p => [p.slug, p]));
  if (!want.size || [...want.keys()].some(k => !live.has(k))) throw new Fail(404, 'not_found');
  if (name.length < 2 || !phone || addr.length < 4 || !gov || [...want.values()].some(q => !q)) throw new Fail(400, 'bad_input');
  if (b.agree !== true) throw new Fail(400, 'need_consent');
  await limit(env, key, 60, 3600); await limit(env, 'phone:' + phone, 6, 3600); await hit(env, key); await hit(env, 'phone:' + phone); // many customers can share one mobile network address
  const s = await settings(env), fee = feeFor(s, gov), items = [...want].map(([slug, q]) => { const p = live.get(slug); return { slug, name: p.name, qty: q, amount: totalFor(p, q), cost: p.cost || null, pack: p.pack || 0 }; }), title = JSON.stringify(join(items)), qty = items.reduce((a, i) => a + i.qty, 0), total = items.reduce((a, i) => a + i.amount, 0) + (fee || 0), lang = b.lang === 'en' ? 'en' : 'ar';
  const extra = JSON.stringify({ landmark: str(b.landmark, 200), offers: b.offers === true, agreed: now(), fee, items, ship: shipFor(s, gov), source: 'web', times: { new: now() } });
  if (b.id) { // the customer corrects an order that the shop has not handled yet
    const r = await env.DB.prepare(`UPDATE orders SET product=?, qty=?, total=?, name=?, phone=?, gov=?, addr=?, lang=?, extra=? WHERE id=? AND token=? AND token<>'' AND status='new'`).bind(title, qty, total, name, phone, gov, addr, lang, extra, int(b.id, 1e12), await sha(str(b.token, 80))).run();
    if (!r.meta.changes) throw new Fail(409, 'too_late');
    return json({ ok: true, id: b.id, token: b.token, track: await trackKey(int(b.id, 1e12), await sha(str(b.token, 80))), total, fee });
  }
  const token = random();
  const r = await env.DB.prepare(`INSERT INTO orders (created, product, qty, total, name, phone, gov, addr, lang, extra, token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(now(), title, qty, total, name, phone, gov, addr, lang, extra, await sha(token)).run();
  ctx.waitUntil(notify(env).catch(e => console.error(JSON.stringify({ push: String(e) }))));
  return json({ ok: true, id: r.meta.last_row_id, token, track: await trackKey(r.meta.last_row_id, await sha(token)), total, fee });
}
// What a customer may see about one order: its steps and items, never the name, phone or address.
async function track(req, env) {
  const b = await body(req), key = 'track:' + (req.headers.get('cf-connecting-ip') || 'local'), id = int(b.n, 1e12), phone = omanPhone(b.phone);
  if (!b.k) await limit(env, key, 10, 900);
  const o = id && (b.k || phone) ? await env.DB.prepare(`SELECT * FROM orders WHERE id=?`).bind(id).first() : null, k = o ? await trackKey(o.id, o.token) : '';
  if (!o || !(b.k ? k && await same(str(b.k, 60), k) : o.phone === phone)) { await hit(env, key); throw new Fail(404, 'not_found'); }
  const x = o.extra ? JSON.parse(o.extra) : {};
  return json({ id: o.id, created: o.created, status: o.status, times: { new: o.created, ...x.times }, items: (x.items || [{ name: JSON.parse(o.product), qty: o.qty, amount: o.total }]).map(({ name, qty, amount }) => ({ name, qty, amount })), fee: x.fee ?? null, total: o.total, far: !o.gov.includes('Muscat'), refund: x.ret?.refund || 0, track: k });
}
async function serveMedia(key, req, env) {
  if (!IMG.test(key) && !VID.test(key)) throw new Fail(404, 'not_found');
  const type = Object.keys(TYPES).find(t => key.endsWith('.' + TYPES[t]));
  const head = { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' };
  if (type.startsWith('image')) { const s = await env.MEDIA.get(key, 'stream'); return s ? new Response(s, { headers: head }) : new Response('', { status: 404 }); }
  const data = await env.MEDIA.get(key, { type: 'arrayBuffer', cacheTtl: 86400 }); if (!data) return new Response('', { status: 404 }); // at most 20 MB
  const r = (req.headers.get('range') || '').match(/^bytes=(\d*)-(\d*)$/), size = data.byteLength; // iPhones only play video served in ranges
  if (!r || (!r[1] && !r[2])) return new Response(data, { headers: head });
  const from = r[1] ? +r[1] : Math.max(0, size - r[2]), to = r[1] && r[2] ? Math.min(+r[2], size - 1) : size - 1;
  if (from > to) return new Response('', { status: 416, headers: { 'content-range': `bytes */${size}` } });
  return new Response(new Uint8Array(data, from, to - from + 1), { status: 206, headers: { ...head, 'content-range': `bytes ${from}-${to}/${size}` } });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), p = url.pathname.replace(/\/+$/, '') || '/', api = p.startsWith('/api/');
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.get('origin') !== url.origin) throw new Fail(403, 'origin');
      if (p.startsWith('/media/')) return await serveMedia(p.slice(7), req, env);
      if (p === '/admin') { const n = random(); return html(adminHtml.replaceAll('__NONCE__', n).replace('__LOGO__', art.logo), 200, { 'x-robots-tag': 'noindex', 'content-security-policy': `default-src 'self'; script-src 'nonce-${n}'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' blob: data:; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` }); }
      if (p === '/sw.js') return new Response(SW, { headers: { 'content-type': 'text/javascript', 'cache-control': 'no-cache' } });
      await prepare(env);
      if (p.startsWith('/admin/invoice/')) {
        if (!(await loggedIn(req, env))) return Response.redirect(url.origin + '/admin', 302);
        const o = await env.DB.prepare(`SELECT * FROM orders WHERE id=?`).bind(Number(p.slice(15))).first();
        if (o) { const n = random(); return html(invoicePage({ ...o, product: JSON.parse(o.product), extra: o.extra ? JSON.parse(o.extra) : {} }, await settings(env), n), 200, { 'x-robots-tag': 'noindex', 'content-security-policy': `default-src 'none'; script-src 'nonce-${n}'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'` }); }
      }
      if (p.startsWith('/api/auth/') && (req.method === 'POST' || p === '/api/auth/state')) return await auth(p.slice(10), req, env);
      if (p.startsWith('/api/admin/')) return await admin(p.slice(11), req, env);
      if (p === '/api/order' && req.method === 'POST') return await order(req, env, ctx);
      if (p === '/api/track' && req.method === 'POST') return await track(req, env);
      if (api) throw new Fail(404, 'not_found');
      const list = (await env.DB.prepare(`SELECT * FROM products WHERE live=1 ORDER BY id`).all()).results.map(product), conf = { ...await settings(env), list };
      if (p === '/') return html(homePage(list, conf, url.origin));
      if (p === '/cart') return Response.redirect(url.origin + '/#cart', 302);
      if (p === '/track') return html(trackPage(list, conf));
      if (p.startsWith('/buy/')) return Response.redirect(url.origin + '/p/' + p.slice(5) + '#order', 302); // links shared while the form had its own page
      if (p === '/order') return html(orderPage(list, conf));
      if (p === '/about') return html(aboutPage(list, conf));
      if (p === '/policies') return html(policyPage(list, conf));
      if (p.startsWith('/p/')) {
        const x = product(await env.DB.prepare(`SELECT * FROM products WHERE slug=?`).bind(p.slice(3)).first());
        if (x && (x.live || await loggedIn(req, env))) return html(productPage(x, conf, url.origin, list));
      }
      return html(missingPage(list, conf), 404);
    } catch (e) {
      if (!(e instanceof Fail)) console.error(JSON.stringify({ path: p, error: String(e?.stack || e) }));
      const status = e instanceof Fail ? e.status : 500, code = e instanceof Fail ? e.message : 'server';
      return api ? json({ error: code }, status) : html(missingPage([], {}), status);
    }
  },
};
