/* Service worker de Gumi Club v3.6
   - Instalación como app y uso sin conexión.
   - Red primero: las actualizaciones de GitHub Pages se ven de inmediato.
   - Avisos con la pantalla bloqueada (servidor en push/).
   IMPORTANTE: nunca intercepta las llamadas a Firebase (datos en vivo). */
var window = self; // config.js escribe en window, que aquí no existe

const CACHE_PREFIX = 'gumiclub-';
const VERSION = CACHE_PREFIX + 'v3.6.0';
const SCOPE = self.registration.scope; // p. ej. https://razek123.github.io/GumiClub/
const HOME = new URL('index.html', SCOPE).href;

const CORE = [
  './',
  'index.html',
  'manifest.json',
  'config.js',
  'notifications.js?v=3.6',
  'cotizaciones.js?v=3.5',
  'actualizar.js?v=3.5',
  'icons/icon-192.jpg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
  'icons/logo.jpg',
  'icons/arkaden.jpg'
].map((p) => new URL(p, SCOPE).href);

// Solo se guardan en caché estos orígenes externos (librerías, fuentes y QR)
const CACHEABLE_HOSTS = [
  'cdn.tailwindcss.com',
  'unpkg.com',
  'www.gstatic.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'api.qrserver.com'
];

// ---------------------------------------------------------------------
//  Toque en una notificación. En github.io puede haber otras apps del
//  mismo dominio: solo se enfoca una ventana de Gumi Club.
// ---------------------------------------------------------------------
const TABS = ['inbox', 'catalog', 'order', 'quotes', 'settings', 'card', 'vip', 'pay', 'club', 'avisos'];

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const tab = TABS.includes(data.tab) ? data.tab : 'order';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => c.url.startsWith(SCOPE));
      if (!open) return self.clients.openWindow(SCOPE + '#' + tab);
      open.postMessage({ type: 'GUMI_OPEN_TAB', tab });
      return open.focus();
    })
  );
});

// ---------------------------------------------------------------------
//  Avisos: el push llega vacío y el detalle se pide al servidor.
//  iPhone y Chrome exigen mostrar siempre una notificación.
// ---------------------------------------------------------------------
importScripts('config.js');

const askServer = (path, body) => fetch(self.GUMI_PUSH_ENDPOINT + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

function show(e, renotify) {
  return self.registration.showNotification(e.title, {
    body: e.body,
    tag: 'gumi-' + e.id,
    renotify,
    lang: 'es-MX',
    icon: new URL('icons/icon-192.png', SCOPE).href,
    data: { tab: e.tab }
  });
}

self.addEventListener('push', (event) => event.waitUntil((async () => {
  let d = null;
  try {
    const sub = await self.registration.pushManager.getSubscription();
    const res = await askServer('/pending', { endpoint: sub.endpoint });
    if (res.ok) d = await res.json();
  } catch (e) {
    // Sin conexión con el servidor: se muestra un aviso general
  }
  if (d && d.events.length) {
    for (const e of d.events) await show(e, true);
  } else if (d && d.last) {
    await show(d.last, false); // ya se mostró con el push anterior: no vuelve a sonar
  } else {
    await show({ id: 'general', title: 'Gumi Club 🧸', body: 'Tienes una novedad en Gumi Gumiland', tab: 'avisos' }, true);
  }
})()));

// El navegador cambió la dirección de este celular
self.addEventListener('pushsubscriptionchange', (event) => event.waitUntil((async () => {
  const old = event.oldSubscription;
  if (!old) return; // la app se vuelve a registrar al abrirla
  const sub = event.newSubscription || await self.registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: old.options.applicationServerKey
  });
  await askServer('/renew', { old: old.endpoint, subscription: sub.toJSON() });
})()));

// ---------------------------------------------------------------------
//  Caché
// ---------------------------------------------------------------------
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => Promise.all(CORE.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // Solo borra versiones viejas de ESTA app; el dominio se comparte con otras
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== VERSION).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

function save(key, res) {
  if (!res || !(res.ok || res.type === 'opaque')) return;
  const copy = res.clone();
  caches.open(VERSION).then((c) => c.put(key, copy)).catch(() => {});
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  // Cualquier otro servidor (Firebase, Google APIs, avisos push) pasa directo
  if (!sameOrigin && !CACHEABLE_HOSTS.includes(url.hostname)) return;

  // Archivos de la app: primero red, revalidando siempre con el servidor
  // (GitHub Pages deja 10 minutos de caché); sin internet, la copia guardada.
  if (sameOrigin) {
    const isPage = req.mode === 'navigate';
    const key = isPage ? HOME : req;
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => { if (res.ok) save(key, res); return res; })
        .catch(() => caches.match(key).then((r) => r || Response.error()))
    );
    return;
  }

  // Librerías, fuentes y QR externos: caché primero, se refresca por detrás
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => { save(req, res); return res; })
        .catch(() => cached || Response.error());
      return cached || network;
    })
  );
});
