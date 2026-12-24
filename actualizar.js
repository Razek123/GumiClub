// =====================================================================
//  GUMI CLUB — Actualización automática (window.GumiUpdate)
//
//  Compara los archivos publicados con los que está usando este celular.
//  Si cambiaron, recarga la app sola en cuanto no estorbe. No hay que subir
//  ningún número de versión: basta con publicar.
// =====================================================================
(function () {
  'use strict';

  const EVERY = 5 * 60 * 1000;     // con la app abierta, revisa cada 5 minutos
  const MIN_GAP = 20 * 1000;       // y nunca más seguido que esto
  const CONFIRM = 15 * 1000;       // espera para confirmar que ya terminó de publicarse
  const QUIET = 8 * 1000;          // sin tocar la pantalla antes de recargar
  const FLAG = 'gumi_updated';

  // Los archivos propios que cargó esta página, con su dirección exacta
  const FILES = [new URL('index.html', document.baseURI).href]
    .concat(Array.from(document.scripts, (s) => s.src).filter((src) => src.startsWith(new URL('./', document.baseURI).href)));

  let running = null;   // huella de lo que está abierto
  let candidate = null; // huella nueva vista una vez, por confirmar
  let ready = false;    // hay versión nueva confirmada
  let checking = false;
  let lastCheck = 0;
  let lastTouch = Date.now();
  const edited = new Set();

  async function fingerprint() {
    const texts = await Promise.all(FILES.map(async (url) => {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.text();
    }));
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texts.join('\u0000')));
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function check(force) {
    if (ready) { apply(); return; }
    if (checking || !navigator.onLine || (!force && Date.now() - lastCheck < MIN_GAP)) return;
    checking = true;
    lastCheck = Date.now();
    try {
      const now = await fingerprint();
      if (!running) running = now;
      if (now === running) candidate = null;
      else if (now === candidate) { ready = true; apply(); }
      else {
        // Dos lecturas iguales seguidas: evita recargar a media publicación
        candidate = now;
        setTimeout(() => check(true), CONFIRM);
      }
    } catch (e) {
      // Sin conexión o publicación a medias: se intenta en la siguiente vuelta
    } finally {
      checking = false;
    }
  }

  // ------------------------------------------------------------------
  //  ¿Se puede recargar sin que nadie pierda lo que está haciendo?
  // ------------------------------------------------------------------
  const visible = (el) => Boolean(el && el.getClientRects().length);

  function busy() {
    const el = document.activeElement;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
    // Ventanas abiertas: QR, cámara, fotos, avisos, notas...
    if (Array.from(document.querySelectorAll('.fixed.inset-0')).some(visible) || visible(document.getElementById('qrReaderBox'))) return true;
    // Cambios sin guardar en Pedido, Ajustes, registro o solicitud VIP
    try { if (adminOrderDirty || adminSettingsDirty || registering || state.vipDraftPhoto) return true; } catch (e) {}
    for (const field of edited) {
      if (!field.isConnected || !field.value.trim()) edited.delete(field);
      else if (visible(field) || field.id.startsWith('vip') || field.id.startsWith('rejReason_') || field.id.startsWith('acc')) return true;
    }
    return false;
  }

  document.addEventListener('input', (ev) => {
    const el = ev.target;
    if (!/^(INPUT|TEXTAREA)$/.test(el.tagName) || /^(checkbox|radio|file)$/.test(el.type)) return;
    // Buscadores: no importa perderlos. Cotización: ya guarda borrador sola.
    // Pedido y Ajustes: tienen su propio control de cambios sin guardar.
    const d = el.dataset;
    if (/Search/.test(el.id) || d.search || /^admin(Order|Total|Required|Advance|Global|ClientCustomTag)/.test(el.id)) return;
    if (el.closest('#gumiQuotesRoot') && !d.m) return;
    edited.add(el);
  }, true);

  ['pointerdown', 'keydown', 'scroll'].forEach((type) =>
    document.addEventListener(type, () => { lastTouch = Date.now(); }, { passive: true, capture: true }));

  // ------------------------------------------------------------------
  //  Recarga y vuelve a la misma pestaña
  // ------------------------------------------------------------------
  function apply() {
    if (!ready) return;
    if (!busy() && Date.now() - lastTouch >= QUIET) reload();
    else showPill();
  }

  function currentTab() {
    try {
      if (!state.user) return '';
      if (state.isAdmin) return state.adminTab;
      return ['card', 'order', 'vip', 'pay', 'club'].find((t) => visible(document.getElementById('clientTab-' + t))) || '';
    } catch (e) { return ''; }
  }

  function reload() {
    ready = false; // una sola recarga
    try { sessionStorage.setItem(FLAG, '1'); } catch (e) {}
    const tab = currentTab();
    if (tab) history.replaceState(null, '', location.pathname + location.search + '#' + tab);
    location.reload();
  }

  function showPill() {
    if (document.getElementById('gumiUpdatePill')) return;
    const btn = document.createElement('button');
    btn.id = 'gumiUpdatePill';
    btn.className = 'fixed bottom-4 left-1/2 -translate-x-1/2 z-40 px-4 py-2.5 rounded-full bg-espresso text-white text-xs font-extrabold gumi-shadow whitespace-nowrap';
    btn.innerText = '✨ Nueva versión · Actualizar';
    btn.addEventListener('click', () => {
      if (!busy() || confirm('Hay algo abierto o sin guardar en la pantalla y se puede perder. ¿Actualizar de todos modos?')) reload();
    });
    document.body.appendChild(btn);
  }

  // ------------------------------------------------------------------
  //  Cuándo revisa
  // ------------------------------------------------------------------
  check(true);
  setInterval(() => { if (!document.hidden) check(); }, EVERY);
  setInterval(() => { if (ready) apply(); }, 3000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) check(); });
  window.addEventListener('online', () => check());

  try {
    if (sessionStorage.getItem(FLAG)) {
      sessionStorage.removeItem(FLAG);
      setTimeout(() => window.showToast && window.showToast('✨ Gumi Club se actualizó a la versión más reciente.'), 1200);
    }
  } catch (e) {}

  window.GumiUpdate = { check: () => check(true) };
})();
