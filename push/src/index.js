/* Gumi Club · servidor de avisos con pantalla bloqueada (Cloudflare Worker + Durable Object con SQLite)

   No hay secretos que configurar: las llaves VAPID se crean solas la primera vez y viven en el Durable Object.
   Quién es App Madre y qué clientas están activas o son Estrella se lee en Firestore con la sesión de quien llama.
   El push viaja vacío: el service worker pide aquí el detalle.

   Rutas (CORS para ALLOWED_ORIGINS):
     GET  /vapid        → { publicKey }
     GET  /health       → { ok }
     POST /subscribe    con sesión, { subscription }
     POST /send         con sesión, { audience, title, body, tab, clientId?, kind?, cursor? } → { sent, failed, removed, cursor }
                        App Madre: all | active | star | client | admins. Clientas: solo admins, con títulos fijos.
     POST /renew        { old, subscription }   el navegador cambió la suscripción (la anterior sirve de llave)
     POST /pending      { endpoint } → { events, last }   lo que ese celular aún no ha mostrado
     POST /test         { endpoint }
     POST /unsubscribe  { endpoint } */

const PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)android\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
const JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const BATCH = 40;              // el plan gratis permite 50 peticiones salientes por llamada
const MAX_DEVICES = 10;        // celulares por cuenta
const MAX_QUEUE = 10;          // avisos sin mostrar por celular
const FRESH = 48 * 36e5;       // un aviso sin mostrar caduca a los 2 días
const STALE = 120 * 864e5;     // celular que no abre la app en 4 meses
const CLIENT_LIMIT = 6;        // avisos por minuto y por clienta
const TABS = ['inbox', 'catalog', 'order', 'card', 'vip', 'pay', 'club', 'avisos'];

// Las clientas solo pueden avisar a la App Madre con estos títulos fijos
const CLIENT_KINDS = {
  signup: { title: '🎀 Nueva clienta en Gumi Club', tab: 'catalog' },
  vip: { title: '⭐ Nueva solicitud VIP', tab: 'inbox' },
};

const enc = (s) => new TextEncoder().encode(s);
const b64u = (buf) => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const clean = (v, max) => Array.from(String(v ?? '').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
const validEndpoint = (e) => { try { const u = new URL(e); return e.length <= 1000 && u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname)); } catch { return false; } };
const keyFor = async (endpoint) => 'sub:' + b64u(await crypto.subtle.digest('SHA-256', enc(String(endpoint)))).slice(0, 32);

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

// ---------- Sesión de Firebase (JWT RS256 firmado por Google) ----------
let certs = { at: 0, keys: [] };
async function verify(request, project) {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  try {
    const [h, p, s] = token.split('.'), read = (x) => JSON.parse(new TextDecoder().decode(unb64u(x)));
    const head = read(h), c = read(p), now = Date.now() / 1000;
    if (head.alg !== 'RS256' || c.aud !== project || c.iss !== 'https://securetoken.google.com/' + project || !/^[A-Za-z0-9_-]{1,128}$/.test(c.sub) || !(c.exp > now) || c.iat > now + 60) return null;
    if (Date.now() - certs.at > 36e5 || (!certs.keys.some((k) => k.kid === head.kid) && Date.now() - certs.at > 6e4)) certs = { at: Date.now(), keys: (await (await fetch(JWKS)).json()).keys || [] };
    const jwk = certs.keys.find((k) => k.kid === head.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64u(s), enc(h + '.' + p)) ? { uid: c.sub, token } : null;
  } catch { return null; }
}

// ---------- Firestore con la sesión de quien llama ----------
const docs = (project) => `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents`;

// Las reglas solo dejan leer admins/{uid} a su dueña: si existe, es App Madre
async function isAdmin(project, me) {
  const r = await fetch(`${docs(project)}/admins/${me.uid}`, { headers: { Authorization: 'Bearer ' + me.token } });
  await r.body?.cancel();
  if (r.ok) return true;
  if (r.status === 404 || r.status === 403) return false;
  throw new HttpError(502, 'No se pudo revisar la cuenta');
}

async function clientsFor(project, me, audience) {
  const r = await fetch(`${docs(project)}:runQuery`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + me.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'clients' }], select: { fields: ['status', 'isStar', 'deleted'].map((fieldPath) => ({ fieldPath })) } } }),
  });
  if (!r.ok) throw new HttpError(502, 'No se pudo leer la lista de clientas');
  const out = new Set();
  for (const { document } of await r.json()) {
    if (!document) continue;
    const f = document.fields || {};
    if (f.deleted?.booleanValue === true) continue;
    if (audience === 'active' && f.status?.stringValue === 'pausado') continue;
    if (audience === 'star' && f.isStar?.booleanValue !== true) continue;
    out.add(document.name.split('/').pop());
  }
  return out;
}

export class PushHub {
  constructor(ctx, env) { this.storage = ctx.storage; this.env = env; this.recent = new Map(); }

  async vapid() {
    let k = await this.storage.get('vapid');
    if (!k) {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      const made = { jwk: await crypto.subtle.exportKey('jwk', pair.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)) };
      k = await this.storage.get('vapid');   // otra petición pudo crearlas mientras tanto
      if (!k) { k = made; await this.storage.put('vapid', k); }
    }
    return k;
  }
  // JWT VAPID (RFC 8292) firmado con ES256
  async authHeader(endpoint) {
    const k = await this.vapid(), key = await crypto.subtle.importKey('jwk', k.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const head = b64u(enc(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const body = b64u(enc(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: this.env.VAPID_SUBJECT })));
    return `vapid t=${head}.${body}.${b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc(`${head}.${body}`)))}, k=${k.pub}`;
  }
  async push(key, endpoint) {
    let status = 0;
    try {
      const r = await fetch(endpoint, { method: 'POST', headers: { TTL: '86400', Urgency: 'high', Authorization: await this.authHeader(endpoint) }, body: new Uint8Array(0) });
      status = r.status; try { await r.body?.cancel(); } catch { /* nada */ }
    } catch { /* sin respuesta */ }
    if (status === 404 || status === 410) { await this.storage.delete(key); return 'dead'; }   // app desinstalada o permiso retirado
    if (status >= 200 && status < 300) return 'ok';
    console.error('Push', new URL(endpoint).hostname, status);
    return 'error';
  }
  // Deja el aviso anotado para ese celular; el service worker lo pide en /pending
  async enqueue(key, event) {
    const sub = await this.storage.get(key);
    if (sub) await this.storage.put(key, { ...sub, queue: [...(sub.queue || []), event].slice(-MAX_QUEUE) });
  }

  async send(me, body) {
    const P = this.env.PROJECT_ID, audience = body.audience, admin = await isAdmin(P, me);
    if (!['admins', 'all', 'active', 'star', 'client'].includes(audience)) throw new HttpError(400, 'Destinatarias no válidas');

    let event;
    if (admin) {
      event = { title: clean(body.title, 80) || 'Gumi Club 🧸', body: clean(body.body, 240), tab: TABS.includes(body.tab) ? body.tab : 'order' };
    } else {
      if (audience !== 'admins') throw new HttpError(403, 'Solo la App Madre');
      if (!Object.hasOwn(CLIENT_KINDS, body.kind)) throw new HttpError(400, 'Aviso no válido');
      if (this.tooMany(me.uid)) throw new HttpError(429, 'Demasiados avisos');
      event = { title: CLIENT_KINDS[body.kind].title, body: clean(body.body, 160), tab: CLIENT_KINDS[body.kind].tab };
    }

    let wanted;
    if (audience === 'admins') wanted = (s) => s.admin;
    else if (audience === 'client') wanted = (s) => !s.admin && s.uid === body.clientId;
    else { const uids = await clientsFor(P, me, audience); wanted = (s) => !s.admin && uids.has(s.uid); }

    // Lotes ordenados por llave: borrar celulares muertos no mueve el cursor
    const after = typeof body.cursor === 'string' ? body.cursor : '', now = Date.now(), pending = [];
    for (const [key, sub] of await this.storage.list({ prefix: 'sub:' })) {
      if (sub.seen < now - STALE) await this.storage.delete(key);
      else if (key > after && wanted(sub)) pending.push([key, sub.endpoint]);
    }
    const batch = pending.slice(0, BATCH), note = { ...event, id: crypto.randomUUID().slice(0, 8), at: now };
    await Promise.all(batch.map(([key]) => this.enqueue(key, note)));
    const results = await Promise.all(batch.map(([key, endpoint]) => this.push(key, endpoint)));
    const count = (x) => results.filter((r) => r === x).length;
    return { sent: count('ok'), failed: count('error'), removed: count('dead'), cursor: pending.length > batch.length ? batch.at(-1)[0] : null };
  }
  tooMany(uid) {
    const now = Date.now(), list = (this.recent.get(uid) || []).filter((t) => now - t < 6e4);
    if (this.recent.size > 5000) this.recent.clear();
    this.recent.set(uid, [...list, now]);
    return list.length >= CLIENT_LIMIT;
  }

  // Un celular pertenece a la última cuenta que activó las alertas en él
  async subscribe(me, endpoint) {
    const admin = await isAdmin(this.env.PROJECT_ID, me), key = await keyFor(endpoint), prev = await this.storage.get(key);
    const same = prev && prev.uid === me.uid && prev.admin === admin;
    await this.storage.put(key, { endpoint, uid: me.uid, admin, seen: Date.now(), queue: same ? prev.queue || [] : [], last: same ? prev.last || null : null });
    const mine = [...await this.storage.list({ prefix: 'sub:' })].filter(([, s]) => s.uid === me.uid).sort((a, b) => b[1].seen - a[1].seen);
    for (const [old] of mine.slice(MAX_DEVICES)) await this.storage.delete(old);
  }

  async fetch(request) {
    try { return json(await this.route(request)); }
    catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e); return json({ error: 'Error interno' }, 500);
    }
  }
  async route(request) {
    const path = new URL(request.url).pathname, S = this.storage;
    if (request.method === 'GET' && path === '/vapid') return { publicKey: (await this.vapid()).pub };
    if (request.method === 'GET' && path === '/health') { await S.get('vapid'); return { ok: true }; }
    if (request.method !== 'POST') throw new HttpError(404, 'Ruta no encontrada');

    const me = path === '/subscribe' || path === '/send' ? await verify(request, this.env.PROJECT_ID) : null;
    if ((path === '/subscribe' || path === '/send') && !me) throw new HttpError(401, 'Sesión no válida');
    const body = await request.json().catch(() => null) || {};
    if (path === '/send') return this.send(me, body);

    if (path === '/subscribe' || path === '/renew') {
      const endpoint = body.subscription?.endpoint;
      if (!validEndpoint(endpoint)) throw new HttpError(400, 'Suscripción no válida');
      if (path === '/subscribe') { await this.subscribe(me, endpoint); return { ok: true }; }
      const oldKey = await keyFor(body.old), key = await keyFor(endpoint), prev = await S.get(oldKey);
      if (!prev) throw new HttpError(404, 'Suscripción desconocida');
      await S.delete(oldKey);
      await S.put(key, { ...prev, endpoint, seen: Date.now() });
      return { ok: true };
    }

    const key = await keyFor(body.endpoint);
    if (path === '/unsubscribe') { await S.delete(key); return { ok: true }; }
    const sub = await S.get(key);
    if (!sub) throw new HttpError(404, 'Este celular no está suscrito');
    if (path === '/pending') {
      const events = (sub.queue || []).filter((e) => e.at > Date.now() - FRESH), last = events.at(-1) || sub.last || null;
      await S.put(key, { ...sub, queue: [], last });
      return { events, last };
    }
    if (path === '/test') {
      await this.enqueue(key, { title: '🔔 ¡Alertas activas!', body: 'Así te llegarán los avisos de Gumi Club 🧸', tab: 'avisos', id: 'test', at: Date.now() });
      if (await this.push(key, sub.endpoint) !== 'ok') throw new HttpError(502, 'No se pudo enviar');
      return { ok: true };
    }
    throw new HttpError(404, 'Ruta no encontrada');
  }
}

function cors(request, env, response) {
  const origin = request.headers.get('Origin') || '', h = new Headers(response.headers);
  h.set('Vary', 'Origin');
  if (env.ALLOWED_ORIGINS.split(',').includes(origin)) {
    h.set('Access-Control-Allow-Origin', origin);
    h.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS'); h.set('Access-Control-Allow-Headers', 'Content-Type, Authorization'); h.set('Access-Control-Max-Age', '86400');
  }
  return new Response(response.body, { status: response.status, headers: h });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return cors(request, env, new Response(null, { status: 204 }));
    if (new URL(request.url).pathname === '/') return cors(request, env, json({ ok: true, service: 'Gumi Club · avisos' }));
    return cors(request, env, await env.HUB.get(env.HUB.idFromName('main')).fetch(request));
  },
};
