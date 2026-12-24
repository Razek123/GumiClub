// =====================================================================
//  GUMI CLUB v3.5 — Cotizaciones de la App Madre (window.GumiQuotes)
//  Subpestañas: Cotización · Materiales · Guardadas
//  Firestore: quotes/{id} y materials/catalog (solo administradora)
// =====================================================================
(function () {
  'use strict';

  const DRAFT_KEY = 'gumi_quote_draft_v1_';
  const CATALOG_KEY = 'gumi_materials_v1_';
  const LABOR_RATE = 39;
  const PROFIT = 40;
  const PIECES = ['Torso', 'Pies', 'Mangas', 'Cabeza', 'Melena', 'Guantes', 'Zapatitos'];

  const BASE_MATERIALS = [
    ['Amarillo chillón medio', 100, 80.76], ['Amarillo fuerte grueso', 160, 94.76],
    ['Amarillo grueso (Alize)', 160, 95.76], ['Amarillo mostaza delgado', 100, 83.69],
    ['Amarillo pollo delgado', 100, 115], ['Azul claro delgado', 40, 56.68],
    ['Azul claro mediano', 50, 41.85], ['Azul combinado delgado', 50, 41.85],
    ['Azul fuerte delgado', 50, 41.85], ['Azul marino delgado', 50, 41.85],
    ['Blanco delgado', 100, 55.15], ['Blanco grueso', 100, 50.41],
    ['Blanco L', 1000, 500], ['Blanco XL grueso', 200, 180],
    ['Café claro delgado', 100, 53.99], ['Café oscuro delgado', 100, 53.99],
    ['Durazno medio', 100, 80.48], ['Gris con negro delgado', 50, 41.85],
    ['Gris delgado', 40, 56.68], ['Gris claro delgado', 90, 42.8],
    ['Lavanda delgado', 100, 105], ['Lila delgado', 40, 56.68],
    ['Lila grueso', 100, 70], ['Naranja delgado', 50, 60.74],
    ['Negro delgado Kerubin', 100, 30], ['Negro delgado', 40, 56.68],
    ['Negro medio', 100, 83.69], ['Negro grueso', 100, 46.76],
    ['Negro XL grueso', 200, 180]
  ].map(([name, qty, price], i) => ({ id: `base-${i + 1}`, name, qty, price }));

  let uid = null;
  let q = null;                 // cotización activa
  let dirty = false;            // tiene cambios sin guardar en Firestore
  let view = 'quote';           // quote | materials | saved
  let catalog = [];
  let saved = [];
  let savedError = false;
  let subs = [];
  let draftTimer = null;
  let editingMaterial = null;
  const search = { materials: '', saved: '', picker: '' };

  // ------------------------------------------------------------------
  //  Utilidades
  // ------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const root = () => $('gumiQuotesRoot');
  const col = (name) => window.fdb.collection(name);
  const now = () => firebase.firestore.FieldValue.serverTimestamp();
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m) => window.showToast(m);
  const fail = (e) => alert(window.dbErrorMsg(e));
  const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : 0; };
  const money = (n) => '$' + Math.abs(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const newId = () => 'm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const clone = (o) => JSON.parse(JSON.stringify(o));

  function restText(rest) {
    if (rest >= 0) return money(rest);
    return `$ (${money(rest).slice(1)}) a favor`;
  }

  // ------------------------------------------------------------------
  //  Modelo
  // ------------------------------------------------------------------
  const row = (concept = '', detail = '', orig = 0, unit = 0, used = 0) => ({ concept, detail, orig, unit, used });

  function newQuote() {
    return {
      id: null, title: '', clientId: '', clientName: '', note: '',
      materials: [row()],
      supplies: [
        row('Relleno', 'Algodon', 500, 50, 0),
        row('Argolla', 'Redonda', 100, 0, 0),
        row('Ojos de seguridad (Par)', 'Par', 130, 81, 0),
        row('EMPAQUE', 'Caja / bolsa', 1, 91, 0)
      ],
      laborRate: LABOR_RATE, laborHours: 0, includeLabor: true,
      profitPct: PROFIT, advance: null,
      pieces: {
        cols: [...PIECES],
        rows: ['AMARILLO', 'NARANJA', 'BLANCO', 'RELLENO', 'TIEMPO (min)'].map((name) => ({
          name, time: name.startsWith('TIEMPO'), cells: PIECES.map(() => 0)
        }))
      }
    };
  }

  function exampleQuote() {
    const e = newQuote();
    e.title = 'Ejemplo de cotización';
    e.materials = [
      row('Velluto', 'Amarillo color: 13', 100, 85, 300),
      row('Komfy plus', 'Naranja 73 Mirinda', 100, 70, 100)
    ];
    e.laborHours = 100 / 60;
    e.includeLabor = false;
    e.advance = 500;
    e.pieces.rows[0].cells[0] = 100;
    e.pieces.rows[4].cells[0] = 100;
    return e;
  }

  // Tolera borradores o documentos incompletos
  function normalize(raw) {
    const base = newQuote();
    const d = raw || {};
    const rows = (list) => list.map((r) => row(String(r.concept || ''), String(r.detail || ''), num(r.orig), num(r.unit), num(r.used)));
    const cols = d.pieces && Array.isArray(d.pieces.cols) ? d.pieces.cols.map(String) : base.pieces.cols;
    return {
      id: d.id || null,
      title: d.title || '', clientId: d.clientId || '', clientName: d.clientName || '', note: d.note || '',
      materials: Array.isArray(d.materials) ? rows(d.materials) : base.materials,
      supplies: Array.isArray(d.supplies) ? rows(d.supplies) : base.supplies,
      laborRate: typeof d.laborRate === 'number' ? d.laborRate : LABOR_RATE,
      laborHours: num(d.laborHours),
      includeLabor: d.includeLabor !== false,
      profitPct: typeof d.profitPct === 'number' ? d.profitPct : PROFIT,
      advance: typeof d.advance === 'number' ? d.advance : null,
      pieces: {
        cols,
        rows: d.pieces && Array.isArray(d.pieces.rows)
          ? d.pieces.rows.map((r) => ({ name: String(r.name || ''), time: Boolean(r.time), cells: cols.map((_, i) => num((r.cells || [])[i])) }))
          : base.pieces.rows
      }
    };
  }

  const rowCost = (r) => (r.orig > 0 ? round((r.unit / r.orig) * r.used) : 0);

  function totals(x) {
    const sum = (list) => round(list.reduce((a, r) => a + rowCost(r), 0));
    const materials = sum(x.materials);
    const supplies = sum(x.supplies);
    const labor = round(x.laborRate * x.laborHours);
    const cost = round(materials + supplies + (x.includeLabor ? labor : 0));
    const profit = round(cost * (x.profitPct / 100));
    const total = round(cost + profit);
    return { materials, supplies, labor, cost, profit, total, rest: round(total - (x.advance || 0)) };
  }

  const sumCells = (r) => round(r.cells.reduce((a, b) => a + b, 0));

  function pieceTotal(r) {
    const s = sumCells(r);
    return r.time ? `${(s / 60).toFixed(2)} hrs (${s}m)` : String(s);
  }

  const requiredAdvance = (x, t) => (x.advance > 0 ? round(x.advance) : round(t.total * 0.5));

  // ------------------------------------------------------------------
  //  Borrador en este celular
  // ------------------------------------------------------------------
  function changed() {
    dirty = true;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 400);
  }

  function saveDraft() {
    clearTimeout(draftTimer);
    if (!uid || !q) return;
    try { localStorage.setItem(DRAFT_KEY + uid, JSON.stringify({ q, dirty })); } catch (e) {}
  }

  function loadDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY + uid) || 'null');
      if (d && d.q) { q = normalize(d.q); dirty = Boolean(d.dirty); return; }
    } catch (e) {}
    q = exampleQuote();
    dirty = false;
  }

  document.addEventListener('visibilitychange', () => { if (document.hidden) saveDraft(); });

  function replaceQuote(next, isDirty) {
    if (dirty && !confirm('La cotización abierta tiene cambios sin guardar. ¿Descartarlos y continuar?')) return false;
    q = next;
    dirty = isDirty;
    saveDraft();
    view = 'quote';
    render();
    return true;
  }

  // ------------------------------------------------------------------
  //  Inicio y cierre de sesión
  // ------------------------------------------------------------------
  function init() {
    const user = window.state && window.state.user;
    if (!user || !window.state.isAdmin || uid === user.uid) return;
    reset();
    uid = user.uid;
    loadDraft();

    try { catalog = JSON.parse(localStorage.getItem(CATALOG_KEY + uid) || 'null') || clone(BASE_MATERIALS); } catch (e) { catalog = clone(BASE_MATERIALS); }
    subs.push(col('materials').doc('catalog').onSnapshot((snap) => {
      if (snap.exists && Array.isArray(snap.data().items)) {
        catalog = snap.data().items;
        cacheCatalog();
        if (view === 'materials') renderMaterialList();
      } else if (!snap.metadata.fromCache) {
        // Primera vez: se guarda la lista base
        writeCatalog().catch(() => {});
      }
    }, () => {}));

    subs.push(col('quotes').orderBy('updatedAt', 'desc').limit(300).onSnapshot((snap) => {
      savedError = false;
      saved = snap.docs.map((d) => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id }));
      if (view === 'saved') renderSavedList();
    }, () => { savedError = true; if (view === 'saved') renderSavedList(); }));

    render();
  }

  function reset() {
    saveDraft();
    subs.forEach((u) => { try { u(); } catch (e) {} });
    subs = [];
    uid = null;
    q = null;
    dirty = false;
    saved = [];
    catalog = [];
    editingMaterial = null;
    view = 'quote';
    Object.keys(search).forEach((k) => { search[k] = ''; });
    if (root()) root().innerHTML = '';
    ['gumiPicker', 'gumiPrintArea'].forEach((id) => { if ($(id)) $(id).remove(); });
    document.body.classList.remove('gumi-printing');
  }

  // ------------------------------------------------------------------
  //  Render
  // ------------------------------------------------------------------
  const INPUT = 'w-full bg-white border border-orange-200 rounded-lg px-2 py-1.5 font-bold text-espresso';
  const SOFT = 'px-3 py-2 rounded-xl bg-white border border-orange-200 text-mocha font-extrabold text-[11px]';
  const TH = 'px-1.5 py-2 text-left font-extrabold';

  function render() {
    const el = root();
    if (!el || !q) return;
    const tab = (id, label) => `<button data-act="view" data-v="${id}" aria-pressed="${view === id}" class="py-2 rounded-2xl text-[11px] font-extrabold ${view === id ? 'bg-espresso text-white' : 'bg-vanilla text-mocha border border-orange-200'}">${label}</button>`;
    el.innerHTML = `
      <section class="bg-white rounded-3xl p-4 border border-orange-200 gumi-shadow space-y-4">
        <div class="grid grid-cols-3 gap-1.5">${tab('quote', '📋 Cotización')}${tab('materials', '📚 Materiales')}${tab('saved', '🗂️ Guardadas')}</div>
        ${view === 'quote' ? quoteHTML() : view === 'materials' ? materialsHTML() : savedHTML()}
      </section>`;
    if (view === 'quote') paintTotals();
    if (view === 'materials') renderMaterialList();
    if (view === 'saved') renderSavedList();
  }

  function clientOptions() {
    const clients = window.state.clients || {};
    const list = Object.values(clients).sort((a, b) => a.name.localeCompare(b.name, 'es'));
    const gone = q.clientId && !clients[q.clientId]
      ? `<option value="${esc(q.clientId)}" selected>${esc(q.clientName || 'Clienta')} (ya no está en el catálogo)</option>` : '';
    return `<option value="">✏️ Nombre libre</option>${gone}` + list.map((c) =>
      `<option value="${esc(c.id)}" ${c.id === q.clientId ? 'selected' : ''}>${esc(c.name)} · ${esc(c.qrId)}</option>`).join('');
  }

  function quoteHTML() {
    return `
      <div class="rounded-3xl bg-blushPink text-white p-4 text-center">
        <p class="text-[11px] font-extrabold uppercase tracking-widest">Costo final</p>
        <p data-out="total" class="text-4xl font-extrabold leading-tight">$0.00</p>
      </div>

      <div class="flex flex-wrap gap-1.5">
        <button data-act="new" class="${SOFT}">➕ Nueva</button>
        <button data-act="example" class="${SOFT}">📄 Cargar ejemplo</button>
        <span class="ml-auto self-center text-[11px] font-bold text-mocha">${q.id ? 'Editando una guardada' : 'Sin guardar en la nube'}</span>
      </div>

      <div class="space-y-2">
        <label class="block text-xs font-bold text-mocha">Amigurumi
          <input data-f="title" value="${esc(q.title)}" maxlength="120" placeholder="Ej. León con guantes" class="${INPUT} mt-1" /></label>
        <label class="block text-xs font-bold text-mocha">Clienta
          <select data-act-change="client" class="${INPUT} mt-1">${clientOptions()}</select></label>
        ${q.clientId ? '' : `<input data-f="clientName" value="${esc(q.clientName)}" maxlength="80" placeholder="Nombre de la clienta (opcional)" aria-label="Nombre de la clienta" class="${INPUT}" />`}
      </div>

      <h3 class="text-center font-extrabold text-sm text-espresso uppercase tracking-wider">Cotización de amigurumis</h3>
      ${rowsHTML('materials', '🧶 Estambres y Materiales', 'bg-orange-50', `<button data-act="picker" class="${SOFT}">📚 Catálogo</button>`)}
      ${rowsHTML('supplies', '🎀 Relleno, Accesorios y Empaque', 'bg-teal-50', '')}

      <div class="bg-teal-50 rounded-2xl border border-teal-200 p-3 space-y-2">
        <p class="text-xs font-extrabold text-espresso">✋ Mano de obra</p>
        <div class="grid grid-cols-3 gap-2 items-end">
          <label class="text-[11px] font-bold text-mocha">$ por hora<input data-n="laborRate" type="number" inputmode="decimal" min="0" step="any" value="${q.laborRate}" class="${INPUT} mt-0.5" /></label>
          <label class="text-[11px] font-bold text-mocha">Horas<input data-n="laborHours" type="number" inputmode="decimal" min="0" step="any" value="${round(q.laborHours)}" class="${INPUT} mt-0.5" /></label>
          <p data-out="labor" class="text-right font-extrabold text-espresso py-1.5"></p>
        </div>
        <label class="flex items-center gap-2 text-xs font-extrabold text-espresso py-1">
          <input data-act-change="includeLabor" type="checkbox" ${q.includeLabor ? 'checked' : ''} class="w-5 h-5 accent-teal-500" /> Sumar mano de obra al Costo Total
        </label>
      </div>

      <div class="bg-amber-50 rounded-2xl border-2 border-amber-300 p-3.5 space-y-2.5 text-sm font-extrabold text-espresso">
        <div class="flex items-center justify-between"><span>COSTO TOTAL</span><span data-out="cost"></span></div>
        <div class="flex items-center justify-between gap-2">
          <label class="flex items-center gap-1.5 text-xs">Porcentaje de Ganancia <input data-n="profitPct" type="number" inputmode="decimal" min="0" step="any" value="${q.profitPct}" class="bg-white border border-amber-300 rounded-lg px-2 py-1 w-20 font-extrabold" /> %</label>
          <span data-out="profit"></span>
        </div>
        <div class="flex items-center justify-between border-t border-amber-300 pt-2.5 text-base"><span>TOTAL</span><span data-out="total"></span></div>
        <div class="flex items-center justify-between gap-2">
          <label class="flex items-center gap-1.5 text-xs">Anticipo $ <input data-n="advance" type="number" inputmode="decimal" min="0" step="any" value="${q.advance ?? ''}" placeholder="50%" class="bg-white border border-amber-300 rounded-lg px-2 py-1 w-28 font-extrabold" /></label>
          <button data-act="half" class="px-3 py-1.5 rounded-xl bg-amber-500 text-white text-xs font-extrabold">50%</button>
        </div>
        <div class="flex items-center justify-between"><span>Restante</span><span data-out="rest"></span></div>
      </div>

      <label class="block text-xs font-bold text-mocha">Nota para la clienta (sale en WhatsApp)
        <textarea data-f="note" rows="2" maxlength="500" placeholder="Ej. Incluye empaque de regalo. Entrega en 3 semanas." class="${INPUT} mt-1">${esc(q.note)}</textarea></label>

      ${piecesHTML()}

      <div class="grid grid-cols-2 gap-2">
        <button data-act="save" class="py-3 rounded-2xl bg-teddy hover:bg-teddyDark text-white font-extrabold text-xs">💾 Guardar</button>
        <button data-act="send" class="py-3 rounded-2xl bg-blushPink hover:bg-blushDark text-white font-extrabold text-xs">📤 Mandar a Pedido</button>
        <button data-act="whatsapp" class="py-3 rounded-2xl bg-teal-50 border border-teal-200 text-teal-800 font-extrabold text-xs">💬 WhatsApp</button>
        <button data-act="print" class="py-3 rounded-2xl bg-vanilla border border-orange-200 text-espresso font-extrabold text-xs">🖨️ Imprimir / PDF</button>
      </div>`;
  }

  function rowsHTML(list, title, tint, extra) {
    const cell = (i, f, type) => type === 'n'
      ? `<input data-list="${list}" data-i="${i}" data-c="${f}" type="number" inputmode="decimal" min="0" step="any" value="${q[list][i][f]}" aria-label="${f}" class="${INPUT} text-right" />`
      : `<input data-list="${list}" data-i="${i}" data-c="${f}" value="${esc(q[list][i][f])}" aria-label="${f}" class="${INPUT}" />`;
    return `
      <div class="${tint} rounded-2xl border border-orange-200 p-3 space-y-2">
        <div class="flex items-center justify-between gap-2"><p class="text-xs font-extrabold text-espresso">${title}</p>${extra}</div>
        <div class="overflow-x-auto -mx-1 px-1">
          <table class="gumi-rows text-xs text-espresso w-full">
            <thead><tr class="text-[11px] text-mocha">
              <th class="${TH}">Concepto</th><th class="${TH}">Detalle</th><th class="${TH}" style="width:92px">Cantidad original</th>
              <th class="${TH}" style="width:92px">Costo Unitario</th><th class="${TH}" style="width:92px">Cantidad Usada</th>
              <th class="${TH} text-right" style="width:92px">Costo total</th><th style="width:36px"></th>
            </tr></thead>
            <tbody>${q[list].map((r, i) => `
              <tr>
                <td class="p-0.5" data-label="Concepto">${cell(i, 'concept')}</td><td class="p-0.5" data-label="Detalle">${cell(i, 'detail')}</td>
                <td class="p-0.5" data-label="Original">${cell(i, 'orig', 'n')}</td><td class="p-0.5" data-label="Costo $">${cell(i, 'unit', 'n')}</td><td class="p-0.5" data-label="Usada">${cell(i, 'used', 'n')}</td>
                <td class="p-1.5 text-right font-extrabold whitespace-nowrap" data-label="Costo total"><span data-row="${list}-${i}"></span></td>
                <td class="gumi-del"><button data-act="delrow" data-list="${list}" data-i="${i}" aria-label="Eliminar fila" class="w-8 h-8 text-red-500 font-extrabold">✕</button></td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="flex items-center justify-between">
          <button data-act="addrow" data-list="${list}" class="${SOFT}">➕ Fila</button>
          <p class="text-xs font-extrabold text-espresso">Subtotal: <span data-out="${list}"></span></p>
        </div>
      </div>`;
  }

  function piecesHTML() {
    const p = q.pieces;
    const hasTime = p.rows.some((r) => r.time);
    return `
      <div class="bg-vanilla rounded-2xl border border-orange-200 p-3 space-y-2">
        <p class="text-xs font-extrabold text-espresso">🧩 Desglose por piezas <span class="font-bold text-mocha">(gramos por color y minutos)</span></p>
        <div class="overflow-x-auto -mx-1 px-1">
          <table class="text-xs text-espresso" style="min-width:${230 + p.cols.length * 104}px;width:100%">
            <thead><tr><th class="gumi-stick" style="width:140px"></th>
              ${p.cols.map((c, i) => `<th class="p-0.5 font-normal"><div class="flex items-center">
                <input data-pcol="${i}" value="${esc(c)}" aria-label="Nombre de la pieza" class="${INPUT}" />
                <button data-act="delcol" data-i="${i}" aria-label="Eliminar pieza ${esc(c)}" class="w-7 h-8 shrink-0 text-red-500 font-extrabold">✕</button></div></th>`).join('')}
              <th class="p-1.5 text-right font-extrabold">Total</th></tr></thead>
            <tbody>${p.rows.map((r, ri) => `
              <tr class="${r.time ? 'bg-peachCream' : ''}">
                <td class="p-0.5 gumi-stick"><div class="flex items-center">
                  <input data-prow="${ri}" value="${esc(r.name)}" aria-label="Nombre de la fila" class="${INPUT}" />
                  <button data-act="delprow" data-i="${ri}" aria-label="Eliminar fila ${esc(r.name)}" class="w-7 h-8 shrink-0 text-red-500 font-extrabold">✕</button></div></td>
                ${r.cells.map((v, ci) => `<td class="p-0.5"><input data-pr="${ri}" data-pc="${ci}" type="number" inputmode="decimal" min="0" step="any" value="${v || ''}" aria-label="${esc(r.name)} ${esc(p.cols[ci])}" class="${INPUT} text-right" /></td>`).join('')}
                <td class="p-1.5 text-right font-extrabold whitespace-nowrap" data-ptotal="${ri}"></td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button data-act="addcol" class="${SOFT}">➕ Pieza</button>
          <button data-act="addprow" class="${SOFT}">➕ Fila</button>
          ${hasTime ? '' : `<button data-act="addtime" class="${SOFT}">➕ Tiempo (min)</button>`}
        </div>
        <button data-act="transfer" class="w-full py-2.5 px-2 rounded-xl bg-mintPastel text-white font-extrabold text-xs">🔄 Pasar totales de gramos y tiempo (hrs) a la cotización</button>
      </div>`;
  }

  // Solo cambia los números calculados, para no perder el cursor al escribir
  function paintTotals() {
    const el = root();
    const t = totals(q);
    const out = { ...Object.fromEntries(Object.entries(t).map(([k, v]) => [k, money(v)])), rest: restText(t.rest) };
    el.querySelectorAll('[data-out]').forEach((n) => { n.innerText = out[n.dataset.out]; });
    ['materials', 'supplies'].forEach((list) => q[list].forEach((r, i) => {
      const n = el.querySelector(`[data-row="${list}-${i}"]`);
      if (n) n.innerText = money(rowCost(r));
    }));
    q.pieces.rows.forEach((r, i) => {
      const n = el.querySelector(`[data-ptotal="${i}"]`);
      if (n) n.innerText = pieceTotal(r);
    });
  }

  // ------------------------------------------------------------------
  //  Materiales en línea
  // ------------------------------------------------------------------
  const cacheCatalog = () => { try { localStorage.setItem(CATALOG_KEY + uid, JSON.stringify(catalog)); } catch (e) {} };

  function writeCatalog() {
    cacheCatalog();
    return col('materials').doc('catalog').set({ items: catalog, updatedAt: now() });
  }

  function filteredCatalog(text) {
    const words = plain(text).split(/\s+/).filter(Boolean);
    return catalog
      .filter((m) => words.every((w) => plain(m.name).includes(w)))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  function materialForm(m) {
    return `
      <div class="bg-peachCream/70 border border-pink-200 rounded-2xl p-3 space-y-2" data-form="${m ? esc(m.id) : 'new'}">
        <p class="text-xs font-extrabold text-espresso">${m ? '✎ Editar material' : '➕ Agregar material'}</p>
        <input data-m="name" value="${esc(m ? m.name : '')}" maxlength="80" placeholder="Nombre (ej. Rosa pastel medio)" aria-label="Nombre" class="${INPUT}" />
        <div class="grid grid-cols-2 gap-2">
          <label class="text-[11px] font-bold text-mocha">Gramos<input data-m="qty" type="number" inputmode="decimal" min="0" step="any" value="${m ? m.qty : ''}" class="${INPUT} mt-0.5" /></label>
          <label class="text-[11px] font-bold text-mocha">Precio $<input data-m="price" type="number" inputmode="decimal" min="0" step="any" value="${m ? m.price : ''}" class="${INPUT} mt-0.5" /></label>
        </div>
        <div class="flex gap-2">
          ${m ? `<button data-act="mcancel" class="flex-1 ${SOFT}">Cancelar</button>` : ''}
          <button data-act="msave" class="flex-1 py-2 rounded-xl bg-teddy text-white font-extrabold text-xs">${m ? 'Guardar cambios' : 'Agregar'}</button>
        </div>
      </div>`;
  }

  function materialsHTML() {
    return `
      <h3 class="text-center font-extrabold text-sm text-espresso uppercase tracking-wider">Materiales en línea</h3>
      <input data-search="materials" value="${esc(search.materials)}" placeholder="🔍 Buscar material..." aria-label="Buscar material" class="${INPUT}" />
      <div id="gumiMaterialList" class="space-y-2"></div>
      ${materialForm(null)}
      <button data-act="restore" class="w-full ${SOFT}">↺ Restaurar base (29)</button>`;
  }

  function renderMaterialList() {
    const el = $('gumiMaterialList');
    if (!el) return;
    const list = filteredCatalog(search.materials);
    el.innerHTML = `<p class="text-[11px] font-bold text-mocha">${list.length} de ${catalog.length} materiales</p>` + (list.map((m) => (editingMaterial === m.id
      ? materialForm(m)
      : `<div class="bg-vanilla border border-orange-100 rounded-2xl p-3 flex items-center gap-2">
          <div class="min-w-0 flex-1">
            <p class="text-xs font-extrabold text-espresso break-words">${esc(m.name)}</p>
            <p class="text-[11px] text-mocha font-bold">${m.qty} g · ${money(m.price)} · <span class="text-teddyDark">${money(m.qty > 0 ? m.price / m.qty : 0)}/g</span></p>
          </div>
          <button data-act="muse" data-id="${esc(m.id)}" class="px-3 py-2 rounded-xl bg-blushPink text-white font-extrabold text-[11px] shrink-0">+ Usar</button>
          <button data-act="medit" data-id="${esc(m.id)}" aria-label="Editar ${esc(m.name)}" class="w-8 h-8 shrink-0 font-extrabold text-teddy">✎</button>
          <button data-act="mdel" data-id="${esc(m.id)}" aria-label="Eliminar ${esc(m.name)}" class="w-8 h-8 shrink-0">🗑️</button>
        </div>`)).join('') || '<p class="text-xs text-mocha text-center py-4">No hay materiales con ese nombre.</p>');
  }

  function useMaterial(id) {
    const m = catalog.find((x) => x.id === id);
    if (!m) return;
    const next = row(m.name, '', m.qty, m.price, 0);
    const blank = q.materials.findIndex((r) => !r.concept && !r.detail && !r.unit && !r.used);
    if (blank >= 0) q.materials[blank] = next; else q.materials.push(next);
    changed();
    toast(`🧶 "${m.name}" agregado a la cotización. Escribe los gramos usados.`);
  }

  async function saveMaterial(form) {
    const get = (k) => form.querySelector(`[data-m="${k}"]`).value;
    const item = { name: get('name').trim(), qty: num(get('qty')), price: num(get('price')) };
    if (!item.name || !item.qty) { alert('Escribe el nombre y los gramos del material.'); return; }
    const id = form.dataset.form;
    if (id === 'new') catalog = [...catalog, { id: newId(), ...item }];
    else catalog = catalog.map((m) => (m.id === id ? { id, ...item } : m));
    editingMaterial = null;
    render();
    await writeCatalog();
    toast('📚 Catálogo actualizado.');
  }

  // ------------------------------------------------------------------
  //  Selector rápido de materiales dentro de la cotización
  // ------------------------------------------------------------------
  function openPicker() {
    search.picker = '';
    const el = document.createElement('div');
    el.id = 'gumiPicker';
    el.className = 'fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4';
    el.innerHTML = `
      <div class="bg-white rounded-[32px] max-w-sm w-full max-h-[80vh] flex flex-col p-5 gumi-shadow space-y-3" role="dialog" aria-modal="true" aria-label="Elegir material">
        <div class="flex items-center justify-between"><h4 class="font-extrabold text-sm text-espresso">📚 Elegir material</h4>
          <button data-pick="close" class="text-mocha font-extrabold px-2 py-1" aria-label="Cerrar">✕</button></div>
        <input id="gumiPickerSearch" placeholder="🔍 Buscar..." aria-label="Buscar material" class="${INPUT}" />
        <div id="gumiPickerList" class="overflow-y-auto space-y-1.5"></div>
      </div>`;
    document.body.appendChild(el);
    const paint = () => {
      $('gumiPickerList').innerHTML = filteredCatalog(search.picker).map((m) => `
        <button data-pick="${esc(m.id)}" class="w-full text-left bg-vanilla border border-orange-100 rounded-xl px-3 py-2">
          <span class="block text-xs font-extrabold text-espresso">${esc(m.name)}</span>
          <span class="block text-[11px] font-bold text-mocha">${m.qty} g · ${money(m.price)}</span></button>`).join('')
        || '<p class="text-xs text-mocha text-center py-4">Sin resultados.</p>';
    };
    paint();
    $('gumiPickerSearch').addEventListener('input', (e) => { search.picker = e.target.value; paint(); });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pick]');
      if (!b && e.target !== el) return;
      if (b && b.dataset.pick !== 'close') { useMaterial(b.dataset.pick); render(); }
      el.remove();
    });
  }

  // ------------------------------------------------------------------
  //  Piezas -> cotización
  // ------------------------------------------------------------------
  function transferPieces() {
    const done = [];
    const missing = [];
    const all = [...q.materials, ...q.supplies];

    q.pieces.rows.forEach((r) => {
      const sum = sumCells(r);
      if (!sum) return;
      if (r.time) return;
      const name = plain(r.name);
      if (!name) return;
      // Primero el nombre exacto; si no, que aparezca en el concepto o detalle
      let found = all.filter((x) => plain(x.concept) === name || plain(x.detail) === name);
      if (!found.length) found = all.filter((x) => plain(`${x.concept} ${x.detail}`).includes(name));
      if (found.length === 1) { found[0].used = sum; done.push(`${r.name}: ${sum} g`); }
      else missing.push(found.length ? `${r.name} (coincide con ${found.length} filas)` : `${r.name} (sin fila con ese nombre)`);
    });

    const minutes = q.pieces.rows.filter((r) => r.time).reduce((a, r) => a + sumCells(r), 0);
    if (minutes) { q.laborHours = minutes / 60; done.push(`Tiempo: ${(minutes / 60).toFixed(2)} hrs`); }

    if (!done.length && !missing.length) { alert('El desglose está vacío. Escribe gramos o minutos en alguna pieza.'); return; }
    changed();
    render();
    if (done.length) toast(`🔄 ${done.join(' · ')}`);
    if (missing.length) alert(`No pude pasar estos totales, escríbelos a mano en "Cantidad Usada":\n\n• ${missing.join('\n• ')}`);
  }

  // ------------------------------------------------------------------
  //  Guardadas
  // ------------------------------------------------------------------
  function savedHTML() {
    return `
      <input data-search="saved" value="${esc(search.saved)}" placeholder="🔍 Buscar por amigurumi o clienta..." aria-label="Buscar cotización" class="${INPUT}" />
      <div id="gumiSavedList" class="space-y-2"></div>`;
  }

  function renderSavedList() {
    const el = $('gumiSavedList');
    if (!el) return;
    if (savedError) { el.innerHTML = '<p class="text-xs text-mocha text-center py-4">⚠️ No se pudieron leer. Publica las reglas nuevas (firestore.rules v3.5) en Firebase Console.</p>'; return; }
    const text = plain(search.saved);
    const list = saved.filter((s) => plain(`${s.title} ${s.clientName}`).includes(text));
    el.innerHTML = list.map((s) => `
      <div class="bg-vanilla border ${s.id === q.id ? 'border-blushPink' : 'border-orange-100'} rounded-2xl p-3 space-y-2">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0"><p class="text-xs font-extrabold text-espresso break-words">${esc(s.title || 'Sin nombre')}</p>
            <p class="text-[11px] font-bold text-mocha">${esc(s.clientName || 'Sin clienta')} · ${esc(window.fmtDate(s.updatedAt))}</p></div>
          <p class="text-sm font-extrabold text-blushPink shrink-0">${money(s.total || 0)}</p>
        </div>
        <div class="grid grid-cols-3 gap-1.5">
          <button data-act="open" data-id="${esc(s.id)}" class="${SOFT}">Abrir</button>
          <button data-act="dup" data-id="${esc(s.id)}" class="${SOFT}">Duplicar</button>
          <button data-act="del" data-id="${esc(s.id)}" class="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-600 font-extrabold text-[11px]">Eliminar</button>
        </div>
      </div>`).join('') || `<p class="text-xs text-mocha text-center py-4">${saved.length ? 'No hay cotizaciones con ese texto.' : 'Todavía no guardas cotizaciones.'}</p>`;
  }

  function resolvedClientName() {
    const c = q.clientId && window.state.clients[q.clientId];
    return c ? c.name : q.clientName;
  }

  async function saveQuote() {
    if (!q.title.trim()) { alert('Escribe el nombre del amigurumi para guardar la cotización.'); return; }
    const current = q;
    const ref = current.id ? col('quotes').doc(current.id) : col('quotes').doc();
    const { id, ...data } = clone(current);
    const t = totals(current);
    const doc = { ...data, title: current.title.trim(), clientName: resolvedClientName(), cost: t.cost, total: t.total, updatedAt: now() };
    if (!current.id) doc.createdAt = now();
    const snapshot = JSON.stringify(current);
    await ref.set(doc, { merge: true });
    // Si siguió escribiendo mientras se guardaba, esos cambios quedan pendientes
    const untouched = JSON.stringify(current) === snapshot;
    current.id = ref.id;
    if (q === current) { dirty = !untouched; saveDraft(); if (view === 'quote' && untouched) render(); }
    toast('💾 Cotización guardada.');
  }

  async function deleteQuote(id) {
    const s = saved.find((x) => x.id === id);
    if (!s || !confirm(`¿Eliminar la cotización "${s.title || 'Sin nombre'}"? No se puede deshacer.`)) return;
    await col('quotes').doc(id).delete();
    if (q.id === id) { q.id = null; dirty = true; saveDraft(); }
    toast('🗑️ Cotización eliminada.');
  }

  // ------------------------------------------------------------------
  //  Mandar a Pedido, WhatsApp e impresión
  // ------------------------------------------------------------------
  async function sendToOrder() {
    const c = window.state.clients[q.clientId];
    const title = q.title.trim();
    const t = totals(q);
    if (!c) { alert('Elige una clienta del catálogo para mandarle el pedido.'); return; }
    if (!title) { alert('Escribe el nombre del amigurumi.'); return; }
    if (t.total <= 0) { alert('El total está en $0. Revisa las cantidades usadas.'); return; }

    const adv = requiredAdvance(q, t);
    const warn = [];
    if (adv > t.total) warn.push(`⚠️ El anticipo (${money(adv)}) es mayor que el total.`);
    if (!c.awaitingDeposit && c.totalPrice > 0 && c.orderStep < 4) warn.push(`⚠️ Reemplaza su pedido actual "${c.orderTitle}" y su anticipo pagado vuelve a $0.`);
    const ask = `¿Mandar este presupuesto a ${c.name}?\n\n${title}\nTotal: ${money(t.total)}\nAnticipo para iniciar: ${money(adv)}${warn.length ? '\n\n' + warn.join('\n') : ''}`;
    if (!confirm(ask)) return;

    const msg = `📋 Presupuesto listo para "${title}": Total ${money(t.total)} (Anticipo para iniciar: ${money(adv)}).`;
    const ref = col('clients').doc(c.id);
    const batch = window.fdb.batch();
    batch.update(ref, {
      orderTitle: title,
      orderDate: 'Esperando anticipo para agendar',
      orderDateISO: '',
      totalPrice: t.total,
      requiredAdvance: adv,
      advancePrice: 0,
      awaitingDeposit: true,
      orderStep: 0,
      lastEvent: { msg, at: Date.now() }
    });
    batch.set(ref.collection('history').doc(), {
      msg: `Presupuesto enviado "${title}" · Total ${money(t.total)} · Anticipo requerido ${money(adv)}`, by: 'admin', at: now()
    });
    await batch.commit();
    window.selectAdminClient(c.id);
    if (window.GumiNotif) window.GumiNotif.pushToClient(c.id, '📋 Tu presupuesto está listo', `${title}: total ${money(t.total)}, anticipo ${money(adv)}`, 'order');
    toast(`📤 Presupuesto enviado a ${c.name}.`);
  }

  function whatsapp() {
    const c = window.state.clients[q.clientId];
    const t = totals(q);
    const name = resolvedClientName();
    const lines = [
      `¡Hola${name ? ' ' + name : ''}! 🧸🌸 Esta es tu cotización de Gumi Gumiland:`,
      '',
      `🧶 ${q.title.trim() || 'Amigurumi personalizado'}`,
      `💰 Total: ${money(t.total)}`,
      `✅ Anticipo para iniciar: ${money(requiredAdvance(q, t))}`
    ];
    if (q.note.trim()) lines.push('', `📝 ${q.note.trim()}`);
    const phone = c && c.phone ? c.phone.replace(/\D/g, '').slice(-10) : '';
    window.open(`https://wa.me/${phone.length === 10 ? '52' + phone : ''}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
  }

  function printQuote() {
    const t = totals(q);
    const td = (v, right) => `<td${right ? ' class="r"' : ''}>${esc(v)}</td>`;
    const line = (r) => `<tr>${td(r.concept)}${td(r.detail)}${td(r.orig, 1)}${td(money(r.unit), 1)}${td(r.used, 1)}${td(money(rowCost(r)), 1)}</tr>`;
    const used = (list) => list.filter((r) => r.concept || r.detail || rowCost(r));
    const sum = (label, value, cls = '') => `<tr class="${cls}"><td colspan="5">${esc(label)}</td><td class="r">${esc(value)}</td></tr>`;
    const pieces = q.pieces.rows.filter((r) => sumCells(r) > 0);

    if ($('gumiPrintArea')) $('gumiPrintArea').remove();
    const el = document.createElement('div');
    el.id = 'gumiPrintArea';
    el.innerHTML = `
      <h1>Cotización de amigurumis</h1>
      <p><b>${esc(q.title || 'Amigurumi')}</b>${resolvedClientName() ? ` · ${esc(resolvedClientName())}` : ''} · ${new Date().toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' })}</p>
      <table>
        <thead><tr><th>Concepto</th><th>Detalle</th><th>Cantidad original</th><th>Costo Unitario</th><th>Cantidad Usada</th><th>Costo total</th></tr></thead>
        <tbody>
          ${used(q.materials).map(line).join('')}${used(q.supplies).map(line).join('')}
          <tr>${td('Mano de obra')}${td(q.includeLabor ? '' : 'No incluida en el costo')}${td('')}${td(money(q.laborRate) + '/hr', 1)}${td(round(q.laborHours) + ' hrs', 1)}${td(money(t.labor), 1)}</tr>
          ${sum('COSTO TOTAL', money(t.cost), 's')}
          ${sum(`Porcentaje de Ganancia (${q.profitPct}%)`, money(t.profit), 's')}
          ${sum('TOTAL / COSTO FINAL', money(t.total), 's big')}
          ${sum('Anticipo', money(q.advance || 0), 's')}
          ${sum('Restante', restText(t.rest), 's')}
        </tbody>
      </table>
      ${pieces.length ? `<h2>Desglose por piezas</h2><table>
        <thead><tr><th></th>${q.pieces.cols.map((c) => `<th>${esc(c)}</th>`).join('')}<th>Total</th></tr></thead>
        <tbody>${pieces.map((r) => `<tr>${td(r.name)}${r.cells.map((v) => td(v || '', 1)).join('')}${td(pieceTotal(r), 1)}</tr>`).join('')}</tbody></table>` : ''}
      ${q.note.trim() ? `<p><b>Nota:</b> ${esc(q.note.trim())}</p>` : ''}
      <p class="foot">Gumi Gumiland · @gumigumiland_n.n — Gumi Club por Arkaden</p>`;
    document.body.appendChild(el);
    document.body.classList.add('gumi-printing');
    window.print();
  }

  const style = document.createElement('style');
  style.textContent = `
    /* Celular: cada fila apilada, con los cuatro números a la vista */
    @media (max-width: 767px) {
      .gumi-rows, .gumi-rows tbody { display: block; }
      .gumi-rows thead { display: none; }
      .gumi-rows tr { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); padding: 8px 0; border-bottom: 1px solid #E6B88A66; position: relative; }
      .gumi-rows td { grid-column: span 3; padding: 2px; }
      .gumi-rows td:nth-child(1) { grid-column: span 6; }
      .gumi-rows td:nth-child(2) { grid-column: span 5; }
      .gumi-rows td.gumi-del { grid-column: 12; grid-row: 1; align-self: end; margin-left: -4px; }
      .gumi-rows td[data-label]::before { content: attr(data-label); display: block; font-size: 10px; font-weight: 700; color: #795548; text-align: left; }
      .gumi-rows td:nth-child(6)::before { text-align: right; margin-bottom: 7px; }
    }
    /* Computadora: más ancho, para ver la hoja completa como tabla */
    @media (min-width: 768px) {
      #adminAppWrapper main:has(#adminTab-quotes:not(.hidden)) { max-width: 60rem; }
    }
    #gumiQuotesRoot .gumi-stick { position: sticky; left: 0; z-index: 1; background: #FFFBF5; }
    #gumiPrintArea { display: none; }
    @media print {
      body.gumi-printing { background: #fff !important; display: block !important; min-height: 0 !important; }
      body.gumi-printing > *:not(#gumiPrintArea) { display: none !important; }
      body.gumi-printing > #gumiPrintArea { display: block; padding: 0 2px; box-sizing: border-box; color: #3E2723; font: 600 12px Quicksand, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      #gumiPrintArea h1 { font-size: 20px; font-weight: 800; text-align: center; margin: 0 0 8px; }
      #gumiPrintArea h2 { font-size: 14px; font-weight: 800; margin: 16px 0 6px; }
      #gumiPrintArea p { margin: 6px 0; }
      #gumiPrintArea table { width: 100%; border-collapse: collapse; }
      #gumiPrintArea th, #gumiPrintArea td { border: 1px solid #E6B88A; padding: 5px 7px; text-align: left; }
      #gumiPrintArea th { background: #FFF0F3; font-weight: 800; }
      #gumiPrintArea .r { text-align: right; white-space: nowrap; }
      #gumiPrintArea .s td { background: #FFFBF5; font-weight: 800; }
      #gumiPrintArea .big td { background: #FF7597; color: #fff; font-size: 15px; }
      #gumiPrintArea tr { break-inside: avoid; }
      #gumiPrintArea .foot { text-align: center; color: #795548; margin-top: 18px; font-size: 11px; }
      @page { margin: 14mm; }
    }`;
  document.head.appendChild(style);

  // ------------------------------------------------------------------
  //  Eventos (delegados en el contenedor)
  // ------------------------------------------------------------------
  function onInput(ev) {
    const el = ev.target;
    const d = el.dataset;
    if (!q) return;
    if (d.search) { search[d.search] = el.value; if (d.search === 'materials') renderMaterialList(); else renderSavedList(); return; }
    if (d.f) q[d.f] = el.value;
    else if (d.n) q[d.n] = d.n === 'advance' && el.value === '' ? null : num(el.value);
    else if (d.list && d.c) q[d.list][d.i][d.c] = ['concept', 'detail'].includes(d.c) ? el.value : num(el.value);
    else if (d.pcol) q.pieces.cols[d.pcol] = el.value;
    else if (d.prow) q.pieces.rows[d.prow].name = el.value;
    else if (d.pr) q.pieces.rows[d.pr].cells[d.pc] = num(el.value);
    else return;
    changed();
    paintTotals();
  }

  function onChange(ev) {
    const act = ev.target.dataset.actChange;
    if (!q || !act) return;
    if (act === 'includeLabor') { q.includeLabor = ev.target.checked; changed(); paintTotals(); }
    if (act === 'client') {
      const c = window.state.clients[ev.target.value];
      q.clientId = c ? c.id : '';
      q.clientName = c ? c.name : '';
      changed();
      render();
    }
  }

  const ACTIONS = {
    view: (d) => { view = d.v; editingMaterial = null; render(); },
    new: () => replaceQuote(newQuote(), false),
    example: () => replaceQuote(exampleQuote(), false),
    picker: openPicker,
    addrow: (d) => { q[d.list].push(row()); changed(); render(); },
    delrow: (d) => {
      const r = q[d.list][d.i];
      if ((r.concept || r.detail) && !confirm(`¿Eliminar "${r.concept || r.detail}"?`)) return;
      q[d.list].splice(Number(d.i), 1); changed(); render();
    },
    half: () => { q.advance = round(totals(q).total * 0.5); changed(); render(); },
    addcol: () => { q.pieces.cols.push('Pieza ' + (q.pieces.cols.length + 1)); q.pieces.rows.forEach((r) => r.cells.push(0)); changed(); render(); },
    delcol: (d) => {
      const i = Number(d.i);
      if (q.pieces.rows.some((r) => r.cells[i]) && !confirm(`¿Eliminar la pieza "${q.pieces.cols[i]}" y sus cantidades?`)) return;
      q.pieces.cols.splice(i, 1); q.pieces.rows.forEach((r) => r.cells.splice(i, 1)); changed(); render();
    },
    addprow: () => {
      const at = q.pieces.rows.findIndex((r) => r.time);
      q.pieces.rows.splice(at < 0 ? q.pieces.rows.length : at, 0, { name: 'COLOR', time: false, cells: q.pieces.cols.map(() => 0) });
      changed(); render();
    },
    addtime: () => { q.pieces.rows.push({ name: 'TIEMPO (min)', time: true, cells: q.pieces.cols.map(() => 0) }); changed(); render(); },
    delprow: (d) => {
      const r = q.pieces.rows[d.i];
      if (sumCells(r) && !confirm(`¿Eliminar la fila "${r.name}" y sus cantidades?`)) return;
      q.pieces.rows.splice(Number(d.i), 1); changed(); render();
    },
    transfer: transferPieces,
    save: saveQuote,
    send: sendToOrder,
    whatsapp,
    print: printQuote,
    open: (d) => { const s = saved.find((x) => x.id === d.id); if (s) replaceQuote(normalize(s), false); },
    dup: (d) => {
      const s = saved.find((x) => x.id === d.id);
      if (s && replaceQuote({ ...normalize(s), id: null, title: `${s.title || 'Cotización'} (copia)` }, true)) toast('📄 Copia lista. Toca Guardar para conservarla.');
    },
    del: (d) => deleteQuote(d.id),
    muse: (d) => useMaterial(d.id),
    medit: (d) => { editingMaterial = d.id; renderMaterialList(); },
    mcancel: () => { editingMaterial = null; renderMaterialList(); },
    msave: (d, btn) => saveMaterial(btn.closest('[data-form]')),
    mdel: async (d) => {
      const m = catalog.find((x) => x.id === d.id);
      if (!m || !confirm(`¿Eliminar "${m.name}" del catálogo?`)) return;
      catalog = catalog.filter((x) => x.id !== d.id);
      renderMaterialList();
      await writeCatalog();
    },
    restore: async () => {
      if (!confirm('¿Restaurar los 29 materiales base a su nombre, gramos y precio originales?\n\nLos materiales que tú agregaste se conservan.')) return;
      const ids = new Set(BASE_MATERIALS.map((m) => m.id));
      catalog = [...clone(BASE_MATERIALS), ...catalog.filter((m) => !ids.has(m.id))];
      renderMaterialList();
      await writeCatalog();
      toast('↺ Catálogo base restaurado.');
    }
  };

  async function onClick(ev) {
    const btn = ev.target.closest('[data-act]');
    if (!btn || !q || btn.disabled) return;
    btn.disabled = true; // evita guardar o mandar dos veces con doble toque
    try { await ACTIONS[btn.dataset.act](btn.dataset, btn); } catch (e) { fail(e); } finally { btn.disabled = false; }
  }

  function bind() {
    const el = root();
    if (!el) return;
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    el.addEventListener('click', onClick);
  }

  bind();
  window.GumiQuotes = { init, reset, render };
  if (typeof window.startModules === 'function') window.startModules();
})();
