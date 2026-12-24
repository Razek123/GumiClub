/* Service worker de Gumi Club v3.5
   - Instalación como app y uso sin conexión.
   - Red primero: las actualizaciones de GitHub Pages se ven de inmediato.
   - Avisos push (Firebase Cloud Messaging) con la pantalla bloqueada.
   IMPORTANTE: nunca intercepta las llamadas a Firebase (datos en vivo). */
var window = self; // config.js escribe en window, que aquí no existe

const CACHE_PREFIX = 'gumiclub-';
const VERSION = CACHE_PREFIX + 'v3.5.0';
const SCOPE = self.registration.scope; // p. ej. https://razek123.github.io/GumiClub/
const HOME = new URL('index.html', SCOPE).href;

const CORE = [
  './',
  'index.html',
  'manifest.json',
  'config.js',
  'notifications.js?v=3.5',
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
//  Toque en una notificación. Se registra ANTES de cargar Firebase para
//  decidir nosotros qué ventana abrir: en github.io puede haber otras apps
//  del mismo dominio y Firebase enfocaría cualquiera de ellas.
// ---------------------------------------------------------------------
const TABS = ['inbox', 'catalog', 'order', 'quotes', 'settings', 'card', 'vip', 'pay', 'club', 'avisos'];

self.addEventListener('notificationclick', (event) => {
  event.stopImmediatePropagation();
  event.notification.close();

  const raw = event.notification.data || {};
  const data = (raw.FCM_MSG && raw.FCM_MSG.data) || raw;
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
//  Firebase Cloud Messaging en segundo plano
// ---------------------------------------------------------------------
try {
  importScripts(
    'https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js',
    'https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js'
  );
  importScripts('config.js');

  if (self.GUMI_FIREBASE && !/^PEGA/i.test(self.GUMI_FIREBASE.apiKey || 'PEGA')) {
    firebase.initializeApp(self.GUMI_FIREBASE);
    firebase.messaging().onBackgroundMessage((payload) => {
      // Con bloque "notification" Firebase ya la muestra: no duplicar
      if (payload.notification) return undefined;
      const d = payload.data || {};
      return self.registration.showNotification(d.title || 'Gumi Club 🧸', {
        body: d.body || 'Tienes una novedad en Gumi Gumiland',
        icon: new URL('icons/icon-192.png', SCOPE).href,
        data: d
      });
    });
  }
} catch (e) {
  // Sin mensajería la app sigue funcionando (caché y avisos dentro de la app)
}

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
