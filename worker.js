// =====================================================================
//  GUMI CLUB v3.5 — Cloudflare Worker que envía los avisos push (FCM v1)
//
//  Secretos (Settings > Variables and Secrets > tipo "Secret"):
//    FIREBASE_SERVICE_ACCOUNT  JSON completo de la cuenta de servicio
//    FIREBASE_WEB_API_KEY      la apiKey que está en config.js
//  Variables opcionales (tipo "Text"):
//    ALLOWED_ORIGIN  orígenes permitidos separados por coma, sin / final
//    APP_URL         dirección de la app, con / final
//
//  NUNCA subas el JSON de la cuenta de servicio a GitHub.
// =====================================================================

const DEFAULT_ORIGIN = 'https://razek123.github.io,https://gumi-club.netlify.app';
const DEFAULT_APP_URL = 'https://razek123.github.io/GumiClub/';

// El plan gratuito permite 50 peticiones salientes por ejecución. Se reservan
// 10 para validar y leer; si hay más celulares, la app pide el siguiente lote.
const BATCH = 40;

const TABS = ['inbox', 'catalog', 'order', 'card', 'vip', 'pay', 'club', 'avisos'];

// Las clientas solo pueden avisar a la App Madre con estos títulos fijos
const CLIENT_KINDS = {
  signup: { title: '🎀 Nueva clienta en Gumi Club', tab: 'catalog' },
  vip: { title: '⭐ Nueva solicitud VIP', tab: 'inbox' }
};
const CLIENT_LIMIT = 6; // avisos por minuto y por clienta

let cachedToken = null; // { value, exp, email }
const recent = new Map(); // uid -> marcas de tiempo

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: cors ? 204 : 403, headers: cors || {} });
    if (!cors) return json({ error: 'origin_not_allowed' }, 403, {});
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors);

    try {
      return json(await handle(request, env), 200, cors);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status, cors);
      console.error(e);
      return json({ error: 'internal_error' }, 500, cors);
    }
  }
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function handle(request, env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT || !env.FIREBASE_WEB_API_KEY) throw new HttpError(500, 'missing_secrets');
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);

  const uid = await verifyUser(request, env);

  let body;
  try { body = await request.json(); } catch (e) { throw new HttpError(400, 'invalid_json'); }
  const audience = body && body.audience;
  if (!['admins', 'all', 'active', 'star', 'client'].includes(audience)) throw new HttpError(400, 'invalid_audience');

  const access = await accessToken(sa);
  const db = firestore(sa.project_id, access);
  const callerIsAdmin = Boolean(await db.get(`admins/${uid}`));

  let message;
  if (callerIsAdmin) {
    message = {
      title: clean(body.title, 80) || 'Gumi Club 🧸',
      body: clean(body.body, 240),
      tab: TABS.includes(body.tab) ? body.tab : 'order'
    };
  } else {
    if (audience !== 'admins') throw new HttpError(403, 'admin_only');
    const kind = CLIENT_KINDS[body.kind];
    if (!kind) throw new HttpError(400, 'invalid_kind');
    if (tooMany(uid)) throw new HttpError(429, 'too_many_requests');
    message = { title: kind.title, body: clean(body.body, 160), tab: kind.tab };
  }

  const all = await collectTokens(db, audience, body.clientId);

  // Lotes ordenados por ruta: borrar tokens muertos no mueve el cursor
  const after = typeof body.cursor === 'string' ? body.cursor : '';
  const pending = all.filter((t) => t.path > after);
  const batch = pending.slice(0, BATCH);

  const results = await Promise.all(batch.map((t) => sendOne(sa.project_id, access, t.token, message, env)));
  const dead = batch.filter((t, i) => results[i] === 'dead');
  if (dead.length) {
    const deadTokens = new Set(dead.map((t) => t.token));
    // Incluye copias del mismo token guardadas en otras cuentas
    await db.remove(all.duplicates.filter((t) => deadTokens.has(t.token)).map((t) => t.path));
  }

  return {
    sent: results.filter((r) => r === 'ok').length,
    failed: results.filter((r) => r === 'error').length,
    removed: dead.length,
    cursor: pending.length > batch.length ? batch[batch.length - 1].path : null
  };
}

// ---------------------------------------------------------------------
//  Destinatarias
// ---------------------------------------------------------------------
async function collectTokens(db, audience, clientId) {
  let docs = [];

  if (audience === 'client') {
    if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientId)) throw new HttpError(400, 'invalid_client');
    docs = await db.query(`clients/${clientId}`, { from: [{ collectionId: 'fcmTokens' }] });
  } else if (audience === 'admins') {
    const admins = await db.query('', { from: [{ collectionId: 'admins' }], limit: 5 });
    docs = (await Promise.all(admins.map((a) => db.query(a.path, { from: [{ collectionId: 'fcmTokens' }] })))).flat();
  } else {
    const [clients, tokens] = await Promise.all([
      db.query('', {
        from: [{ collectionId: 'clients' }],
        select: { fields: ['status', 'isStar', 'deleted'].map((fieldPath) => ({ fieldPath })) }
      }),
      db.query('', { from: [{ collectionId: 'fcmTokens', allDescendants: true }] })
    ]);
    const allowed = new Set(clients.filter(({ data }) =>
      data.deleted !== true
      && (audience !== 'active' || data.status !== 'pausado')
      && (audience !== 'star' || data.isStar === true)
    ).map((c) => c.path));
    docs = tokens.filter((t) => allowed.has(t.path.split('/').slice(0, 2).join('/')));
  }

  docs = docs
    .filter((d) => typeof d.data.token === 'string' && d.data.token)
    .map((d) => ({ path: d.path, token: d.data.token }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));

  const seen = new Set();
  const unique = docs.filter((d) => !seen.has(d.token) && seen.add(d.token));
  unique.duplicates = docs;
  return unique;
}

// ---------------------------------------------------------------------
//  Envío FCM HTTP v1
// ---------------------------------------------------------------------
async function sendOne(projectId, access, token, msg, env) {
  const appUrl = env.APP_URL || DEFAULT_APP_URL;
  try {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          notification: { title: msg.title, body: msg.body },
          data: { tab: msg.tab },
          webpush: {
            headers: { Urgency: 'high', TTL: '86400' },
            notification: { icon: appUrl + 'icons/icon-192.png', lang: 'es-MX' },
            fcm_options: { link: `${appUrl}#${msg.tab}` }
          }
        }
      })
    });
    if (res.ok) return 'ok';

    const err = (await res.json().catch(() => ({}))).error || {};
    const code = (err.details || []).map((d) => d.errorCode).find(Boolean);
    if (code === 'UNREGISTERED' || err.status === 'NOT_FOUND') return 'dead';
    console.error('FCM', res.status, err.status, code || '');
    return 'error';
  } catch (e) {
    return 'error';
  }
}

// ---------------------------------------------------------------------
//  Autenticación
// ---------------------------------------------------------------------
async function verifyUser(request, env) {
  const m = /^Bearer (.+)$/.exec(request.headers.get('Authorization') || '');
  if (!m) throw new HttpError(401, 'missing_token');
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_WEB_API_KEY)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: m[1] }) }
  );
  const data = await res.json().catch(() => ({}));
  const user = res.ok && data.users && data.users[0];
  if (!user || user.disabled || !/^[A-Za-z0-9_-]{1,128}$/.test(user.localId || '')) throw new HttpError(401, 'invalid_token');
  return user.localId;
}

async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.email === sa.client_email && cachedToken.exp > now + 60) return cachedToken.value;

  const claims = {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  };
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}`;
  const pem = sa.private_key.replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${b64url(new Uint8Array(sig))}`
    }).toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new HttpError(500, 'service_account_rejected');
  cachedToken = { value: data.access_token, exp: now + (data.expires_in || 3600), email: sa.client_email };
  return cachedToken.value;
}

function b64url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ---------------------------------------------------------------------
//  Firestore REST (solo lo necesario)
// ---------------------------------------------------------------------
function firestore(projectId, access) {
  const root = `projects/${projectId}/databases/(default)/documents`;
  const base = `https://firestore.googleapis.com/v1/${root}`;
  const headers = { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' };
  const parse = (doc) => ({
    path: doc.name.slice(root.length + 1),
    data: Object.fromEntries(Object.entries(doc.fields || {}).map(([k, v]) => [k, v.stringValue ?? v.booleanValue ?? null]))
  });

  return {
    async get(path) {
      const res = await fetch(`${base}/${path}`, { headers });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`firestore get ${res.status}`);
      return parse(await res.json());
    },
    async query(parent, structuredQuery) {
      const res = await fetch(`${base}${parent ? '/' + parent : ''}:runQuery`, {
        method: 'POST', headers, body: JSON.stringify({ structuredQuery })
      });
      if (!res.ok) throw new Error(`firestore query ${res.status}`);
      return (await res.json()).filter((r) => r.document).map((r) => parse(r.document));
    },
    async remove(paths) {
      await fetch(`${base}:commit`, {
        method: 'POST', headers,
        body: JSON.stringify({ writes: paths.map((p) => ({ delete: `${root}/${p}` })) })
      }).catch(() => {});
    }
  };
}

// ---------------------------------------------------------------------
//  Utilidades
// ---------------------------------------------------------------------
function clean(value, max) {
  return Array.from(String(value ?? '').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}

function tooMany(uid) {
  const now = Date.now();
  const list = (recent.get(uid) || []).filter((t) => now - t < 60000);
  list.push(now);
  if (recent.size > 5000) recent.clear();
  recent.set(uid, list);
  return list.length > CLIENT_LIMIT;
}

function corsHeaders(request, env) {
  const allowed = (env.ALLOWED_ORIGIN || DEFAULT_ORIGIN).split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
  const origin = request.headers.get('Origin') || '';
  if (!allowed.includes('*') && !allowed.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': allowed.includes('*') ? '*' : origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
