// =====================================================================
//  GUMI CLUB v3.6 — Campanita, avisos en vivo y push (window.GumiNotif)
//
//  Capa 1: avisos dentro de la app con Firestore (broadcasts, adminAlerts).
//  Capa 2: alertas con pantalla bloqueada (Web Push). Las envía el servidor
//          de la carpeta push/, en la dirección GUMI_PUSH_ENDPOINT.
// =====================================================================
(function () {
  'use strict';

  const SEEN_KEY = 'gumi_notif_seen_';
  const PUSH_KEY = 'gumi_push_on_';

  const AUDIENCE = { all: '👥 Todas', active: '🟢 Solo activas', star: '⭐ Solo Estrella VIP' };
  const ADMIN_TABS = ['catalog', 'inbox', 'quotes', 'order', 'settings'];
  const CLIENT_TABS = ['card', 'order', 'vip', 'pay', 'club'];

  let session = null;      // `${uid}|${rol}` activo
  let user = null;
  let isAdmin = false;
  let subs = [];
  let broadcasts = [];
  let alerts = [];
  let rulesMissing = false;
  let previousSeen = 0;    // para resaltar lo nuevo mientras el modal está abierto
  let pushBusy = false;
  let audio = null;

  // ------------------------------------------------------------------
  //  Utilidades
  // ------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const db = () => window.fdb;
  const now = () => firebase.firestore.FieldValue.serverTimestamp();
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (msg) => { if (typeof window.showToast === 'function') window.showToast(msg); };

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, String(value));
    } catch (e) {}
    return null;
  }

  function millis(ts) {
    if (ts && typeof ts.toMillis === 'function') return ts.toMillis();
    return typeof ts === 'number' ? ts : 0;
  }

  function when(ts) {
    const ms = millis(ts);
    return ms ? new Date(ms).toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'ahora';
  }

  const hasEndpoint = () => /^https?:/.test(window.GUMI_PUSH_ENDPOINT || '');

  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  // ------------------------------------------------------------------
  //  Sonido suave + vibración corta
  // ------------------------------------------------------------------
  // Los celulares solo permiten audio después del primer toque
  document.addEventListener('pointerdown', () => {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
    } catch (e) {}
  }, { passive: true });

  function ping() {
    try { if (navigator.vibrate && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate([60, 40, 60]); } catch (e) {}
    if (!audio || audio.state !== 'running') return;
    try {
      [[659.25, 0], [880, 0.14]].forEach(([freq, delay]) => {
        const t = audio.currentTime + delay;
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
        osc.connect(gain).connect(audio.destination);
        osc.start(t);
        osc.stop(t + 0.4);
      });
    } catch (e) {}
  }

  // ------------------------------------------------------------------
  //  Sesión
  // ------------------------------------------------------------------
  function stop() {
    subs.forEach((u) => { try { u(); } catch (e) {} });
    subs = [];
    broadcasts = [];
    alerts = [];
    rulesMissing = false;
    session = null;
    user = null;
    isAdmin = false;
    closeModal();
    paintBadges();
  }

  function onAuthReady(nextUser, nextIsAdmin) {
    const next = nextUser ? `${nextUser.uid}|${nextIsAdmin ? 'A' : 'C'}` : null;
    if (next && next === session) return;
    stop();
    if (!next || !db()) return;

    session = next;
    user = nextUser;
    isAdmin = Boolean(nextIsAdmin);
    // La primera vez en este celular no se cuenta todo el historial como nuevo
    if (!isAdmin && !store(SEEN_KEY + user.uid)) store(SEEN_KEY + user.uid, Date.now());

    listen('broadcasts', 20, (docs, fresh) => {
      broadcasts = docs;
      if (isAdmin) return;
      const news = fresh.filter((b) => forMe(b) && millis(b.at) > lastSeen());
      if (news.length) { toast(`📢 ${news[0].title}: ${news[0].body}`); ping(); }
    });

    if (isAdmin) {
      listen('adminAlerts', 50, (docs, fresh) => {
        alerts = docs;
        const news = fresh.filter((a) => a.read === false);
        if (news.length) { toast(alertText(news[0])); ping(); }
      });
    }

    if (store(PUSH_KEY + user.uid) && canPush() && Notification.permission === 'granted') {
      syncPush().catch(() => {});
    }
    routeFromHash();
  }

  function listen(collection, max, apply) {
    const mine = session;
    let primed = false;
    subs.push(db().collection(collection).orderBy('at', 'desc').limit(max).onSnapshot((snap) => {
      if (mine !== session) return;
      const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const added = primed ? snap.docChanges().filter((c) => c.type === 'added').map((c) => ({ id: c.doc.id, ...c.doc.data() })) : [];
      primed = true;
      apply(docs, added);
      refresh();
    }, (err) => {
      if (mine !== session) return;
      rulesMissing = Boolean(err && err.code === 'permission-denied');
      refresh();
    }));
  }

  // ------------------------------------------------------------------
  //  Qué ve cada quién y cuánto falta por leer
  // ------------------------------------------------------------------
  function forMe(b) {
    const me = window.state && window.state.me;
    if (b.audience === 'active') return Boolean(me) && me.status !== 'pausado';
    if (b.audience === 'star') return Boolean(me && me.isStar);
    return true;
  }

  const lastSeen = () => Number(user && store(SEEN_KEY + user.uid)) || 0;
  const myBroadcasts = () => broadcasts.filter(forMe);
  const myMoves = () => ((window.state && window.state.myHistory) || []);

  function unread() {
    if (!user) return 0;
    if (isAdmin) return alerts.filter((a) => a.read === false).length;
    const seen = lastSeen();
    return myBroadcasts().filter((b) => millis(b.at) > seen).length
      + myMoves().filter((h) => h.by === 'admin' && millis(h.at) > seen).length;
  }

  function paintBadges() {
    const n = unread();
    [['clientNotifBadge', !isAdmin], ['adminNotifBadge', isAdmin]].forEach(([id, mine]) => {
      const el = $(id);
      if (!el) return;
      el.innerText = n > 99 ? '99+' : String(n);
      el.classList.toggle('hidden', !mine || n === 0);
    });
  }

  function markClientSeen() {
    const newest = Math.max(0, ...broadcasts.map((b) => millis(b.at)), ...myMoves().map((h) => millis(h.at)));
    store(SEEN_KEY + user.uid, Math.max(Date.now(), newest));
  }

  function refresh() {
    if (isOpen()) {
      if (user && !isAdmin) markClientSeen();
      renderLists();
    }
    paintBadges();
  }

  // ------------------------------------------------------------------
  //  Modal
  // ------------------------------------------------------------------
  const isOpen = () => Boolean($('gumiNotifModal')) && !$('gumiNotifModal').classList.contains('hidden');

  function ensureModal() {
    if ($('gumiNotifModal')) return;
    const el = document.createElement('div');
    el.id = 'gumiNotifModal';
    el.className = 'hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4';
    el.innerHTML = `
      <div class="bg-white rounded-[32px] max-w-sm w-full max-h-[88vh] overflow-y-auto p-5 gumi-shadow pop-in space-y-4" role="dialog" aria-modal="true" aria-labelledby="gumiNotifTitle">
        <div class="flex items-center justify-between">
          <h4 id="gumiNotifTitle" class="font-extrabold text-base text-espresso">🔔 Avisos</h4>
          <button data-notif="close" class="text-mocha font-extrabold px-2 py-1" aria-label="Cerrar">✕</button>
        </div>
        <div id="gumiNotifPush"></div>
        <div id="gumiNotifForm"></div>
        <div id="gumiNotifLists" class="space-y-4"></div>
      </div>`;
    el.addEventListener('click', onModalClick);
    document.body.appendChild(el);
  }

  function openModal() {
    if (!user) return;
    ensureModal();
    previousSeen = lastSeen();
    $('gumiNotifTitle').innerText = isAdmin ? '🔔 Avisos y alertas' : '🔔 Tus avisos';
    $('gumiNotifForm').innerHTML = isAdmin ? formHTML() : '';
    $('gumiNotifModal').classList.remove('hidden');
    renderPush();
    refresh();
  }

  function closeModal() {
    const el = $('gumiNotifModal');
    if (el) el.classList.add('hidden');
  }

  function formHTML() {
    return `
      <div class="bg-peachCream/70 p-3.5 rounded-2xl border border-pink-200 space-y-2">
        <p class="text-xs font-extrabold text-espresso">📢 Enviar aviso a miembros</p>
        <input id="gumiBcTitle" type="text" maxlength="80" placeholder="Título (ej. ¡Nuevos llaveros!)" class="w-full bg-white border border-pink-200 rounded-xl px-3 py-2 font-bold text-espresso" />
        <textarea id="gumiBcBody" rows="3" maxlength="240" placeholder="Mensaje para tus socias..." class="w-full bg-white border border-pink-200 rounded-xl px-3 py-2 font-bold text-espresso"></textarea>
        <select id="gumiBcAudience" aria-label="Quién lo recibe" class="w-full bg-white border border-pink-200 rounded-xl px-3 py-2 font-extrabold text-espresso">
          ${Object.entries(AUDIENCE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
        </select>
        <button data-notif="broadcast" class="w-full py-2.5 rounded-xl bg-blushPink hover:bg-blushDark text-white font-extrabold text-xs uppercase tracking-wider shadow">Enviar aviso</button>
      </div>`;
  }

  const heading = (text, extra = '') => `<div class="flex items-center justify-between gap-2"><p class="text-xs font-extrabold text-mocha uppercase tracking-wider">${text}</p>${extra}</div>`;
  const empty = (text) => `<p class="text-xs text-mocha bg-vanilla rounded-2xl border border-orange-100 p-3 text-center">${text}</p>`;

  function alertText(a) {
    return a.type === 'vip' ? `⭐ ${a.clientName || 'Una clienta'}: ${a.msg}` : `🎀 ${a.msg}`;
  }

  function renderLists() {
    const box = $('gumiNotifLists');
    if (!box) return;
    if (rulesMissing) {
      box.innerHTML = isAdmin
        ? empty('⚠️ Falta publicar las reglas nuevas (firestore.rules v3.5) en Firebase Console para usar los avisos.')
        : empty('Los avisos estarán disponibles muy pronto 🧶');
      return;
    }
    box.innerHTML = isAdmin ? adminListsHTML() : clientListsHTML();
  }

  function adminListsHTML() {
    const markAll = unread() ? '<button data-notif="readall" class="text-[11px] font-extrabold text-blushPink underline">Marcar todas leídas</button>' : '';
    const alertRows = alerts.map((a) => `
      <button data-notif="alert" data-id="${esc(a.id)}" class="w-full text-left p-3 rounded-2xl border-2 ${a.read ? 'bg-vanilla border-orange-100' : 'bg-peachCream/80 border-blushPink'}">
        <span class="block text-xs ${a.read ? 'font-bold text-mocha' : 'font-extrabold text-espresso'}">${esc(alertText(a))}</span>
        <span class="block text-[10px] font-bold text-mocha mt-0.5">${esc(when(a.at))} · ${a.type === 'vip' ? 'Ver en Bandeja VIP' : 'Ver en Catálogo'} →</span>
      </button>`).join('');
    const sent = broadcasts.map((b) => `
      <div class="p-3 rounded-2xl bg-vanilla border border-orange-100 flex items-start justify-between gap-2">
        <div class="min-w-0">
          <p class="text-xs font-extrabold text-espresso break-words">${esc(b.title)}</p>
          <p class="text-xs text-mocha break-words">${esc(b.body)}</p>
          <p class="text-[10px] font-bold text-mocha mt-0.5">${esc(AUDIENCE[b.audience] || '')} · ${esc(when(b.at))}</p>
        </div>
        <button data-notif="delbroadcast" data-id="${esc(b.id)}" class="text-sm px-2 py-1 shrink-0" aria-label="Borrar aviso">🗑️</button>
      </div>`).join('');
    return `
      <div class="space-y-2">${heading('Alertas entrantes', markAll)}${alertRows || empty('Aquí verás los registros nuevos y las solicitudes VIP.')}</div>
      <div class="space-y-2">${heading('Avisos enviados')}${sent || empty('Todavía no has enviado avisos.')}</div>`;
  }

  function clientListsHTML() {
    const row = (title, body, at) => `
      <div class="p-3 rounded-2xl border-2 ${millis(at) > previousSeen ? 'bg-peachCream/80 border-blushPink' : 'bg-vanilla border-orange-100'}">
        ${title ? `<p class="text-xs font-extrabold text-espresso break-words">${esc(title)}</p>` : ''}
        <p class="text-xs ${title ? 'text-mocha' : 'font-bold text-espresso'} break-words">${esc(body)}</p>
        <p class="text-[10px] font-bold text-mocha mt-0.5">${esc(when(at))}</p>
      </div>`;
    const news = myBroadcasts().map((b) => row(b.title, b.body, b.at)).join('');
    const moves = myMoves().slice(0, 10).map((h) => row('', h.msg, h.at)).join('');
    return `
      <div class="space-y-2">${heading('📢 De Gumi Gumiland')}${news || empty('Aún no hay avisos. Aquí te contaremos las novedades 🧸')}</div>
      <div class="space-y-2">${heading('🧾 Tus últimos movimientos')}${moves || empty('Aún no hay movimientos.')}</div>`;
  }

  async function onModalClick(ev) {
    if (ev.target.id === 'gumiNotifModal') { closeModal(); return; }
    const btn = ev.target.closest('[data-notif]');
    if (!btn) return;
    const id = btn.dataset.id;
    try {
      switch (btn.dataset.notif) {
        case 'close': closeModal(); break;
        case 'enable': await enablePush(); break;
        case 'disable': await disablePush(); break;
        case 'test': await testPush(btn); break;
        case 'install': closeModal(); if (window.showInstallHelp) window.showInstallHelp(); break;
        case 'broadcast': await sendBroadcast(btn); break;
        case 'readall': await markAllRead(); break;
        case 'alert': openAlert(id); break;
        case 'delbroadcast':
          if (confirm('¿Borrar este aviso? Las socias dejarán de verlo en su campanita.')) await db().collection('broadcasts').doc(id).delete();
          break;
      }
    } catch (e) {
      alert(window.dbErrorMsg ? window.dbErrorMsg(e) : 'No se pudo completar. Inténtalo de nuevo.');
    }
  }

  function openAlert(id) {
    const a = alerts.find((x) => x.id === id);
    if (!a) return;
    if (!a.read) db().collection('adminAlerts').doc(id).update({ read: true }).catch(() => {});
    closeModal();
    if (a.fromUid && window.state.clients[a.fromUid] && window.selectAdminClient) window.selectAdminClient(a.fromUid);
    goTo(a.type === 'vip' ? 'inbox' : 'catalog');
  }

  async function markAllRead() {
    const pending = alerts.filter((a) => a.read === false);
    if (!pending.length) return;
    const batch = db().batch();
    pending.forEach((a) => batch.update(db().collection('adminAlerts').doc(a.id), { read: true }));
    await batch.commit();
  }

  async function sendBroadcast(btn) {
    const title = $('gumiBcTitle').value.trim();
    const body = $('gumiBcBody').value.trim();
    const audience = $('gumiBcAudience').value;
    if (!title || !body) { alert('Escribe el título y el mensaje del aviso.'); return; }
    if (!confirm(`¿Enviar "${title}" a: ${AUDIENCE[audience]}?`)) return;

    btn.disabled = true;
    try {
      await db().collection('broadcasts').add({ title, body, audience, by: user.uid, at: now() });
      $('gumiBcTitle').value = '';
      $('gumiBcBody').value = '';
      toast('📢 Aviso publicado en la app.');
      const res = await push({ audience, title, body, tab: 'avisos' });
      if (res) toast(`📢 Aviso publicado. Llegó como notificación a ${res.sent} celular${res.sent === 1 ? '' : 'es'}.`);
    } finally {
      btn.disabled = false;
    }
  }

  // ------------------------------------------------------------------
  //  Navegación desde una notificación
  // ------------------------------------------------------------------
  function goTo(tab) {
    if (!user) return;
    if (tab === 'avisos') { openModal(); return; }
    if (isAdmin && ADMIN_TABS.includes(tab)) window.switchAdminTab(tab);
    if (!isAdmin && CLIENT_TABS.includes(tab)) {
      const me = window.state.me;
      window.switchClientTab(tab === 'vip' && me && !me.isStar ? 'card' : tab);
    }
  }

  function routeFromHash() {
    const tab = location.hash.slice(1);
    if (!user || !['avisos', ...ADMIN_TABS, ...CLIENT_TABS].includes(tab)) return;
    history.replaceState(null, '', location.pathname + location.search);
    goTo(tab);
  }

  window.addEventListener('hashchange', routeFromHash);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'GUMI_OPEN_TAB') goTo(ev.data.tab);
    });
  }

  // ------------------------------------------------------------------
  //  Push: activar, registrar este celular, probar, desactivar
  // ------------------------------------------------------------------
  function renderPush() {
    const box = $('gumiNotifPush');
    if (!box) return;
    const card = (html) => { box.innerHTML = `<div class="bg-vanilla p-3.5 rounded-2xl border border-orange-200 text-xs text-mocha space-y-2">${html}</div>`; };

    if (!hasEndpoint()) { box.innerHTML = ''; return; }
    if (isIOS() && !isInstalled()) {
      card(`<p class="font-extrabold text-espresso">📲 Para recibir alertas en tu iPhone, primero instala la app:</p>
        <p>1. Abre esta página en <strong>Safari</strong>.<br>2. Toca <strong>Compartir</strong> (cuadrito con flecha).<br>3. Elige <strong>"Agregar a pantalla de inicio"</strong>.<br>4. Abre Gumi Club desde su ícono y vuelve a esta campanita.</p>
        <p>Necesitas iOS 16.4 o más reciente.</p>`);
      return;
    }
    if (!canPush()) {
      card(isIOS()
        ? '<p>Tu iPhone necesita <strong>iOS 16.4 o más reciente</strong> para recibir alertas. Actualízalo en Ajustes → General → Actualización de software.</p>'
        : '<p>Este navegador no permite alertas con la pantalla bloqueada. En Android abre Gumi Club con <strong>Chrome</strong>.</p>');
      return;
    }
    if (Notification.permission === 'denied') {
      card('<p><strong class="text-espresso">Las alertas están bloqueadas.</strong> Actívalas en los ajustes de tu celular: Notificaciones → Gumi Club (o tu navegador) → Permitir.</p>');
      return;
    }
    if (Notification.permission === 'granted' && store(PUSH_KEY + user.uid)) {
      card(`<div class="flex items-center justify-between gap-2"><p class="font-extrabold text-espresso">✅ Alertas activadas en este celular</p>
        <button data-notif="disable" class="text-[11px] font-extrabold underline shrink-0">Desactivar</button></div>
        <button data-notif="test" class="w-full py-2 rounded-xl bg-white border border-orange-200 text-espresso font-extrabold">Enviar prueba a este celular</button>`);
      return;
    }
    box.innerHTML = `<button data-notif="enable" ${pushBusy ? 'disabled' : ''} class="w-full py-3 rounded-2xl bg-mintPastel text-white font-extrabold text-xs shadow ${pushBusy ? 'opacity-60' : ''}">${pushBusy ? 'Activando…' : '🔔 Activar alertas en pantalla bloqueada'}</button>`;
  }

  async function enablePush() {
    if (pushBusy) return;
    // iPhone exige pedir el permiso directamente en el toque, sin esperas antes
    const asked = Notification.requestPermission();
    pushBusy = true;
    renderPush();
    try {
      if ((await asked) !== 'granted') return;
      await syncPush();
      store(PUSH_KEY + user.uid, '1');
      toast('🔔 Listo: recibirás alertas aunque el celular esté bloqueado.');
    } catch (e) {
      console.warn('Push', e);
      alert('No se pudieron activar las alertas en este celular. Revisa tu conexión e inténtalo de nuevo.');
    } finally {
      pushBusy = false;
      renderPush();
    }
  }

  const canPush = () => 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;

  async function call(path, body, withSession) {
    const headers = { 'Content-Type': 'application/json' };
    if (withSession) headers.Authorization = `Bearer ${await window.fbAuth.currentUser.getIdToken()}`;
    const res = await fetch(window.GUMI_PUSH_ENDPOINT + path, body ? { method: 'POST', keepalive: true, headers, body: JSON.stringify(body) } : {});
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${res.status} ${data.error || ''}`);
    return data;
  }

  const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

  // Registra (o renueva) este celular a nombre de la cuenta abierta
  async function syncPush() {
    const { uid } = user;
    await navigator.serviceWorker.register('sw.js');
    const { pushManager } = await navigator.serviceWorker.ready;
    const { publicKey } = await call('/vapid');
    let sub = await pushManager.getSubscription();
    // Suscripción hecha con otra llave: ya no serviría para recibir
    if (sub && sub.options.applicationServerKey && b64url(sub.options.applicationServerKey) !== publicKey) {
      await sub.unsubscribe();
      sub = null;
    }
    sub = sub || await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) });
    if (!user || user.uid !== uid) return; // cerró sesión mientras tanto
    await call('/subscribe', { subscription: sub.toJSON() }, true);
  }

  async function currentSub() {
    if (!canPush()) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }

  async function testPush(btn) {
    btn.disabled = true;
    try {
      const sub = await currentSub();
      if (!sub) throw new Error('sin suscripción');
      await call('/test', { endpoint: sub.endpoint });
      toast('🔔 Prueba enviada: te llega en unos segundos.');
    } catch (e) {
      console.warn('Push', e);
      alert('No se pudo enviar la prueba. Desactiva y vuelve a activar las alertas en este celular.');
    } finally {
      btn.disabled = false;
    }
  }

  async function disablePush() {
    store(PUSH_KEY + user.uid, null);
    const sub = await currentSub();
    if (sub) {
      await call('/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
    renderPush();
    toast('🔕 Alertas desactivadas en este celular.');
  }

  // Al salir, este celular deja de recibir los avisos de esa cuenta; al volver
  // a entrar se registra solo. Se espera poco: sin internet, cerrar sesión no
  // debe quedarse trabado.
  function beforeLogout() {
    if (!user || !store(PUSH_KEY + user.uid)) return Promise.resolve();
    const drop = currentSub().then((sub) => sub && call('/unsubscribe', { endpoint: sub.endpoint })).catch(() => {});
    return Promise.race([drop, new Promise((r) => setTimeout(r, 1500))]);
  }

  // ------------------------------------------------------------------
  //  Envío (nunca lanza errores: un aviso fallido no debe romper la acción)
  // ------------------------------------------------------------------
  async function push(payload) {
    if (!hasEndpoint() || !window.fbAuth || !window.fbAuth.currentUser) return null;
    try {
      const total = { sent: 0, failed: 0 };
      let cursor = null;
      for (let i = 0; i < 100; i++) {
        let data;
        try {
          data = await call('/send', cursor ? { ...payload, cursor } : payload, true);
        } catch (e) {
          if (!i) throw e;
          break; // ya salieron lotes anteriores: se informa lo enviado
        }
        total.sent += data.sent || 0;
        total.failed += data.failed || 0;
        cursor = data.cursor;
        if (!cursor) break;
      }
      return total;
    } catch (e) {
      console.warn('Push', e);
      return null;
    }
  }

  function pushToClient(clientId, title, body, tab) {
    return push({ audience: 'client', clientId, title, body, tab: tab || 'order' });
  }

  // type: 'signup' (cuenta nueva) | 'vip' (solicitud de cotización)
  function alertAdmins(type, clientName, msg) {
    const uid = window.fbAuth && window.fbAuth.currentUser && window.fbAuth.currentUser.uid;
    if (!uid || !db()) return;
    const name = String(clientName || 'Socia').slice(0, 80);
    const text = String(msg).slice(0, 300);
    db().collection('adminAlerts').add({ type, msg: text, clientName: name, fromUid: uid, read: false, at: now() }).catch(() => {});
    push({ audience: 'admins', kind: type, body: type === 'vip' ? `${name}: ${text}` : text });
  }

  window.GumiNotif = { onAuthReady, openModal, refresh, ping, pushToClient, alertAdmins, beforeLogout };
  if (typeof window.startModules === 'function') window.startModules();
})();
