/* =============================================================================
 *  Calidad — Lucciano's (frontend)
 *  Vanilla JS, sin build. Habla con el Worker calidad-api (window.CALIDAD_API).
 *  Rutas por hash: #/tablero, #/hoy, #/historial, #/equipo, #/tarea/ID
 *  Misma base visual y de código que Asientos (marco común de Herramientas).
 * ============================================================================= */
'use strict';

/* Entrada desde Herramientas: si en este navegador quedó la sesión de OTRA persona,
   se descarta y el portal consigue la de quien está usando la compu. */
(function controlarCuenta() {
  const m = location.hash.match(/^#portal(?:!(\d+))?(?:=.*)?$/);
  if (!m) return;
  try {
    const uid = m[1];
    const token = localStorage.getItem('calidad_token') || '';
    const dueno = localStorage.getItem('herr_uid');
    if (token && uid && dueno !== uid) { localStorage.removeItem('calidad_token'); localStorage.removeItem('herr_uid'); }
    if (uid) history.replaceState(null, '', location.pathname + location.search + location.hash.replace('!' + uid, ''));
  } catch (e) { /* sin storage */ }
})();
try { if (localStorage.getItem('herr_portal') === '0') document.head.insertAdjacentHTML('beforeend', '<style>[aria-label="Volver al portal"]{display:none!important}</style>'); } catch (e) { /* sin storage */ }

// ---------------------------------------------------------------------------
//  Estado y utilidades
// ---------------------------------------------------------------------------
// La dirección del servidor es fija: no se puede cambiar desde un link ni queda guardada en el navegador.
// Se borra la que pudo haber quedado de versiones anteriores.
try { localStorage.removeItem('calidad_api'); } catch (e) { /* sin storage */ }
const API = String(window.CALIDAD_API).replace(/\/$/, '');
const PORTAL = 'https://herramientas.luccianos.com.ar';
const ACCESO_API = 'https://acceso-api.lucciano-viaticos.workers.dev';
const ACCESO_APP = 'calidad';

const S = {
  token: null, user: null, ro: false, mios: [],
  data: null, cargadoAt: 0, render: null,
  f: { q: '', puesto: '', cat: '', urg: '', criticas: false, saturados: false },
  modo: 'kanban', colMovil: 'pendiente', hoyPuesto: null,
  estrategia: 'auto',
};
try {
  S.token = localStorage.getItem('calidad_token');
  S.estrategia = localStorage.getItem('calidad_estrategia') || 'auto';
  S.modo = localStorage.getItem('calidad_modo') || 'kanban';
} catch { /* sin storage */ }

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const esAdmin = () => S.user && S.user.rol === 'admin';
const soloAud = () => !!S.user && S.user.rol === 'auditorias';   // 1.9.0: Mantenimiento: solo Auditorías y NC. 1.9.1: carga los avances de lo derivado a su área
const AREA_AUD = 'Mantenimiento';

const CATEGORIAS = ['Auditoría BPM', 'Verificación POES', 'Laboratorio / Microbiología', 'Asuntos Regulatorios / Rótulos', 'No Conformidad / Desvíos', 'Documentación / KPIs'];
const URG = {
  critica: { t: 'Crítica', largo: 'Crítica (inocuidad / bloqueo)' },
  alta: { t: 'Alta', largo: 'Alta (prioritaria)' },
  media: { t: 'Media', largo: 'Media (planificada)' },
  baja: { t: 'Baja', largo: 'Baja (rutina / mejora)' },
};
const ESTADOS = [
  { id: 'pendiente', t: 'Pendiente', largo: 'Pendiente / por iniciar' },
  { id: 'ejecucion', t: 'En ejecución', largo: 'En ejecución' },
  { id: 'revision', t: 'En revisión', largo: 'En revisión / validación' },
  { id: 'resuelto', t: 'Resuelto', largo: 'Resuelto / cerrado' },
];
const nombreEstado = (id) => (ESTADOS.find(e => e.id === id) || {}).t || id;

function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'ver' + (error ? ' error' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.className = ''; }, error ? 6000 : 3000);
}

/* Redibujo suave: cuando llegan datos nuevos de fondo, la pantalla se actualiza sin saltos (sin animaciones,
   en el mismo lugar del scroll). Si la persona está escribiendo o tiene una ventana abierta, espera a que termine. */
let redibujoPendiente = null;
function ocupadoParaRedibujar() {
  const a = document.activeElement;
  if (a && a.matches && a.matches('input, textarea, select, [contenteditable="true"]')) return true;
  // Solo cuenta una ventana que se esté viendo de verdad (la caja de la ventana existe siempre, adentro de un contenedor oculto)
  return [...document.querySelectorAll('dialog[open], .modal-bg:not(.hidden), .modal.abierto, .hoja.abierta, .overlay.abierto, [aria-modal="true"]')]
    .some(e => !e.closest('[hidden]') && e.getClientRects().length > 0);
}
function redibujoSuave(dibujar) {
  clearTimeout(redibujoPendiente);
  if (ocupadoParaRedibujar()) { redibujoPendiente = setTimeout(() => redibujoSuave(dibujar), 2500); return; }
  if (!document.getElementById('estilo-redibujo')) document.head.insertAdjacentHTML('beforeend', '<style id="estilo-redibujo">.redibujo-suave *, .redibujo-suave *::before, .redibujo-suave *::after { animation: none !important; transition: none !important; }</style>');
  const y = window.scrollY, raiz = document.documentElement;
  const scrolls = [...document.querySelectorAll('main, .main, .contenido, .tabla-wrap')].map(e => [e, e.scrollTop]);
  raiz.classList.add('redibujo-suave');
  Promise.resolve().then(dibujar).catch(() => null).then(() => new Promise(r => setTimeout(r, 60))).then(() => {
    window.scrollTo(0, y);
    scrolls.forEach(([e, t]) => { if (e.isConnected) e.scrollTop = t; });
    requestAnimationFrame(() => requestAnimationFrame(() => raiz.classList.remove('redibujo-suave')));
  });
}

/* ---- Pantallas rápidas: el inicio y la salud muestran al instante lo último que se vio y se actualizan solas
   de fondo (si llegó algo nuevo, la pantalla se vuelve a dibujar). Se guarda en este navegador, por persona. ---- */
const RAPIDAS = /^\/api\/(tablero|salud)(\?|$)/;
const RAPIDA_FRESCA_MS = 15000;
const rapidaEnCurso = new Set();
let rapidaRedibujo = null;
function rapidaClave(path) { let u = ''; try { u = localStorage.getItem('herr_uid') || ''; } catch (e) { /* sin storage */ } return 'rapida:' + u + ':' + path; }
function rapidaGuardar(k, d) { try { localStorage.setItem(k, JSON.stringify({ at: Date.now(), data: d })); } catch (e) { /* sin lugar: se ignora */ } }
// ---------------------------------------------------------------------------
//  Personas: nombre y apellido (como está cargado en el portal) en vez del mail. Se guarda en el
//  navegador para que las pantallas abran al instante y se renueva por atrás al entrar.
// ---------------------------------------------------------------------------
const PERSONAS_K = 'personas_v1:' + location.host;
let PERSONAS = (() => { try { return JSON.parse(localStorage.getItem(PERSONAS_K) || '{}') || {}; } catch (e) { return {}; } })();
function persona(x) {
  const s = String(x ?? '').trim();
  if (!s) return '';
  if (!s.includes('@')) return s === 'sistema' ? 'Sistema' : s;
  const e = s.toLowerCase().replace(/#reemplazado-\d+$/, '');
  if (PERSONAS[e]) return PERSONAS[e];
  const yo = S.user;
  if (yo && String(yo.email || '').toLowerCase() === e && yo.nombre && !String(yo.nombre).includes('@')) return yo.nombre;
  return e.split('@')[0];
}
function cargarPersonas(alCambiar) {
  return api('/api/personas').then(r => {
    const nuevo = (r && r.personas) || {};
    const cambio = JSON.stringify(nuevo) !== JSON.stringify(PERSONAS);
    PERSONAS = nuevo;
    try { localStorage.setItem(PERSONAS_K, JSON.stringify(nuevo)); } catch (e) { /* sin lugar */ }
    if (cambio && alCambiar) alCambiar();
  }).catch(() => null);
}
async function api(path, opts = {}) {
  const metodo = String(opts.method || 'GET').toUpperCase();
  if (metodo !== 'GET') {
    // se cambió algo: lo guardado de las pantallas rápidas (tablero, contadores) ya no vale
    const r = await apiRed(path, opts);
    try { const pre = rapidaClave(''); Object.keys(localStorage).filter(k => k.startsWith(pre)).forEach(k => localStorage.removeItem(k)); } catch (e) { /* sin storage */ }
    return r;
  }
  if (opts.raw || !RAPIDAS.test(path)) return apiRed(path, opts);
  const k = rapidaClave(path);
  let c = null;
  try { c = JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { c = null; }
  if (c && Date.now() - c.at < RAPIDA_FRESCA_MS) return c.data;
  if (!c) { const d = await apiRed(path, opts); rapidaGuardar(k, d); return d; }
  if (!rapidaEnCurso.has(k)) {
    rapidaEnCurso.add(k);
    const hash = location.hash;
    apiRed(path, opts).then(d => {
      const cambio = JSON.stringify(d) !== JSON.stringify(c.data);
      rapidaGuardar(k, d);
      if (cambio && location.hash === hash) { clearTimeout(rapidaRedibujo); rapidaRedibujo = setTimeout(() => redibujoSuave(() => { if (typeof router === 'function') return router(); }), 150); }
    }).catch(() => { /* sin conexión: queda lo guardado */ }).finally(() => rapidaEnCurso.delete(k));
  }
  return c.data;
}

async function apiRed(path, { method = 'GET', body } = {}) {
  let res;
  for (let intento = 0; ; intento++) {
    try {
      res = await fetch(API + path, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (method === 'GET' && [502, 503, 504].includes(res.status) && intento < 2) throw new TypeError('HTTP ' + res.status);
      break;
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      if (method !== 'GET' || intento >= 2) throw new Error(method === 'GET' ? 'No hay conexión con el servidor. Probá de nuevo en unos segundos.' : 'Se cortó la conexión y no sé si se guardó. Actualizá la pantalla antes de volver a intentar.');
      await new Promise(r => setTimeout(r, 700 * (intento + 1)));
    }
  }
  if (res.status === 401 && S.token) {
    salir();
    throw new Error('La sesión se cerró. Volvé a entrar desde el portal.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
  return data;
}

async function conBoton(btn, fn) {
  const txt = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="cargando"></span>'; }
  try { return await fn(); }
  catch (e) { toast(e.message, true); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = txt; } }
}

function modal(html, { ancho = false, alMontar, foco = true } = {}) {
  const m = $('#modal');
  $('.modal-box', m).classList.toggle('ancho', ancho);
  $('.modal-cuerpo', m).innerHTML = html;
  m.hidden = false;
  document.body.classList.add('con-modal');
  const cerrar = () => { m.hidden = true; $('.modal-cuerpo', m).innerHTML = ''; document.body.classList.remove('con-modal'); };
  $('.modal-cerrar', m).onclick = cerrar;
  m.onclick = (e) => { if (e.target === m) cerrar(); };
  if (alMontar) alMontar($('.modal-cuerpo', m), cerrar);
  const primero = foco && matchMedia('(hover: hover)').matches ? $('input:not([type=checkbox]):not([disabled]), textarea:not([disabled])', m) : null;
  if (primero) setTimeout(() => primero.focus(), 30);
  return cerrar;
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) $('.modal-cerrar').click(); });

function confirmar(texto, { boton = 'Sí, seguir', peligro = false } = {}) {
  return new Promise((resolve) => {
    let hecho = false;
    modal(`<h2 style="margin-bottom:6px">¿Confirmás?</h2><p class="muted" style="white-space:pre-line;margin:0 0 18px">${esc(texto)}</p>
      <div class="acciones" style="justify-content:flex-end"><button class="btn" data-no>Cancelar</button><button class="btn ${peligro ? 'btn-rojo' : 'btn-acento'}" data-si>${esc(boton)}</button></div>`, {
      foco: false,
      alMontar: (el, cerrar) => {
        const fin = (v) => { if (hecho) return; hecho = true; cerrar(); resolve(v); };
        $('[data-si]', el).onclick = () => fin(true);
        $('[data-no]', el).onclick = () => fin(false);
        const obs = new MutationObserver(() => { if ($('#modal').hidden) { obs.disconnect(); if (!hecho) { hecho = true; resolve(false); } } });
        obs.observe($('#modal'), { attributes: true });
      },
    });
  });
}

// ---------------------------------------------------------------------------
//  Íconos
// ---------------------------------------------------------------------------
const svgI = (p) => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const ICO = {
  libro: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
  tablero: svgI('<rect x="3" y="3" width="5" height="18" rx="1.5"/><rect x="10" y="3" width="5" height="12" rx="1.5"/><rect x="17" y="3" width="4" height="8" rx="1.5"/>'),
  hoy: svgI('<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3h6v3H9zM9 12l2 2 4-4M9 17h6"/>'),
  hist: svgI('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>'),
  users: svgI('<path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><circle cx="9" cy="8" r="4"/><path d="M17 11a3 3 0 1 0 0-6M21 21v-2a4 4 0 0 0-3-3.87"/>'),
  mas: svgI('<path d="M12 5v14M5 12h14"/>'),
  rayo: svgI('<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>'),
  balanza: svgI('<path d="M12 3v18M7 21h10M5 7h14M5 7l-3 7a3 3 0 0 0 6 0zM19 7l-3 7a3 3 0 0 0 6 0z"/>'),
  search: svgI('<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>'),
  refresh: svgI('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>'),
  check: svgI('<path d="M20 6 9 17l-5-5"/>'),
  arrow: svgI('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  play: svgI('<path d="M7 4v16l13-8z"/>'),
  edit: svgI('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  trash: svgI('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>'),
  up: svgI('<path d="m18 15-6-6-6 6"/>'),
  down: svgI('<path d="m6 9 6 6 6-6"/>'),
  copy: svgI('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>'),
  download: svgI('<path d="M12 3v12M8 11l4 4 4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>'),
  upload: svgI('<path d="M12 15V3M8 7l4-4 4 4"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>'),
  archive: svgI('<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>'),
  clock: svgI('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  alert: svgI('<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>'),
  sun: svgI('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: svgI('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
  grid: svgI('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
  lista: svgI('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'),
  x: svgI('<path d="M6 6l12 12M18 6 6 18"/>'),
  mas2: svgI('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'),
};
const iniciales = (s) => String(s || '?').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w && !/^(y|e|de|del|la|el|los|las)$/i.test(w)).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

function temaActual() { const t = document.documentElement.dataset.theme; return t || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); }
function alternarTema() {
  const nuevo = temaActual() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = nuevo;
  try { localStorage.setItem('calidad_tema', nuevo); } catch { }
  const b = $('#b-tema'); if (b) b.innerHTML = nuevo === 'dark' ? ICO.sun : ICO.moon;
}

// ---------------------------------------------------------------------------
//  Fechas, horas y prioridad
// ---------------------------------------------------------------------------
const diaAR = (n = 0) => new Date(Date.now() - 3 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const hoy = () => diaAR(0);
// 1.4.0: opciones de "Área que lo resuelve" (puestos de Calidad primero, después las otras áreas)
// 1.5.0: varias áreas a cargo de un hallazgo (chips tildables, agrupados: Calidad / Otras áreas)
const chipsArea = (d, elegidas, pre) => {
  const grupos = d.areas_grupos?.length ? d.areas_grupos.map(g => ({ ...g, areas: [...g.areas] })) : [{ grupo: '', areas: [...(d.areas || [])] }];
  const sueltas = (elegidas || []).filter(x => !grupos.some(g => g.areas.includes(x)));
  if (sueltas.length) grupos.push({ grupo: 'Anterior', areas: sueltas });
  return grupos.filter(g => g.areas.length).map(g => `<div class="areas-grupo">${g.grupo ? `<small class="muted">${esc(g.grupo)}</small>` : ''}<div class="chips">${g.areas.map(x =>
    `<label class="chip-ck"><input type="checkbox" data-area-${pre} value="${esc(x)}" ${(elegidas || []).includes(x) ? 'checked' : ''}>${esc(x)}</label>`).join('')}</div></div>`).join('');
};
const areasElegidas = (el, pre) => $$(`[data-area-${pre}]:checked`, el).map(x => x.value);
const tagsArea = (h) => {
  const areas = (h.areas?.length ? h.areas : [h.area]).filter(Boolean), listas = h.areas_listas || [];
  return areas.map(a => areas.length > 1 && listas.includes(a) ? `<span class="tag tag-ok" title="Terminó su parte">✓ ${esc(a)}</span>` : `<span class="tag">${esc(a)}</span>`).join('');
};
// 1.6.0: progreso por área ("2 de 3 áreas listas · falta Mantenimiento")
const progresoAreas = (h) => {
  const areas = h.areas || [];
  if (areas.length < 2 || h.estado === 'cerrada') return '';
  const listas = h.areas_listas || [], faltan = areas.filter(a => !listas.includes(a));
  return `<span class="muted small">${listas.length} de ${areas.length} áreas listas${faltan.length ? ` · ${faltan.length === 1 ? 'falta' : 'faltan'} ${esc(faltan.join(', '))}` : ''}</span>`;
};
// Fecha objetivo de un hallazgo: vencida en rojo mientras no esté cerrado
const tagObjetivo = (h) => {
  if (!h.fecha_objetivo) return '';
  const venc = h.estado !== 'cerrada' && h.fecha_objetivo < hoy();
  return `<span class="tag${venc ? ' tag-vencida' : ''}" title="Fecha de realización objetivo">${venc ? 'Vencido' : 'Objetivo'} ${esc(fmtCorta(h.fecha_objetivo))}</span>`;
};
const fmtCorta = (d) => { if (!d) return 'Sin fecha'; const p = String(d).split('-'); return p.length === 3 ? `${p[2]}/${p[1]}` : d; };
const fmtLarga = (d) => { if (!d) return '—'; const p = String(d).slice(0, 10).split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : d; };
const fmtFH = (iso) => { if (!iso) return '—'; const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };
function fmtHoras(h) {
  h = Number(h) || 0;
  if (h <= 0) return '0 min';
  const m = Math.round(h * 60), hh = Math.floor(m / 60), mm = m % 60;
  if (!hh) return `${mm} min`;
  return mm ? `${hh} h ${mm} min` : `${hh} h`;
}
function horasCorriendo(t) {
  if (!t.iniciado_at) return 0;
  return Math.max(0.25, Math.round(((Date.now() - new Date(t.iniciado_at).getTime()) / 3600e3) * 4) / 4);
}
function etiquetaVence(t) {
  if (t.estado === 'resuelto') return { cls: '', txt: fmtCorta(t.vence) };
  if (t.vence && t.vence < hoy()) return { cls: 'vencida', txt: 'Vencida ' + fmtCorta(t.vence) };
  if (t.vence === hoy()) return { cls: 'hoy', txt: 'Vence hoy' };
  if (t.vence === diaAR(1)) return { cls: '', txt: 'Mañana' };
  return { cls: '', txt: fmtCorta(t.vence) };
}

// Puestos que esta persona puede VER: la Líder todos; el equipo, el suyo y los que la Líder le habilitó (solo para mirar)
const veoPuesto = (id) => esAdmin() || (S.vis || S.mios).includes(id);
const puesto = (id) => (S.data?.puestos || []).find(p => p.id === id);
const nombrePuesto = (id) => puesto(id)?.corto || 'Sin puesto';
const puedeTocar = (t) => !S.ro && (esAdmin() || S.mios.includes(t.puesto_id));
// Participantes: otros puestos que también trabajan en la tarea. Pueden tildar y sumar puntos del checklist.
const partDe = (t) => t.participantes || [];
const participo = (t) => !S.ro && partDe(t).some(p => S.mios.includes(p));
const puedeTildar = (t) => puedeTocar(t) || participo(t);
const esDelPuesto = (t, pid) => t.puesto_id === pid || partDe(t).includes(pid);
const esMia = (t) => S.mios.includes(t.puesto_id) || participo(t);
function chipsParticipantes(t) {
  const ps = partDe(t).map(puesto).filter(Boolean);
  if (!ps.length) return '';
  return `<span class="part" title="También participan: ${esc(ps.map(p => p.corto).join(', '))}">+ ${ps.map(p => avatarPuesto(p, true)).join('')}</span>`;
}
const quienTildo = (c) => c.hecho && c.por ? `<small class="ck-por" title="${esc(persona(c.por))}">${esc(persona(c.por))}</small>` : '';
const puedeCargar = () => !S.ro && (esAdmin() || S.mios.length > 0);

function stats(pid) {
  const p = puesto(pid) || { max_activas: 3 };
  const ts = (S.data?.tareas || []).filter(t => t.puesto_id === pid);
  const act = ts.filter(t => t.estado !== 'resuelto');
  const res = ts.filter(t => t.estado === 'resuelto');
  const criticas = act.filter(t => t.urgencia === 'critica').length;
  const max = p.max_activas || 3;
  const saturado = act.length > max || (act.length >= max && criticas >= 2);
  const limite = !saturado && (act.length === max || criticas >= 1);
  return { activas: act.length, max, resueltas: res.length, criticas, horas: res.reduce((a, t) => a + (Number(t.horas) || 0), 0), saturado, limite };
}

const PESO = { critica: 100, alta: 60, media: 30, baja: 10 };
function puntaje(t, est = S.estrategia) {
  let s = PESO[t.urgencia] || 20;
  const h = hoy();
  if (t.vence) {
    if (t.vence < h) s += 70; else if (t.vence === h) s += 45; else if (t.vence === diaAR(1)) s += 20;
  }
  if (t.estado === 'ejecucion') s += 18;
  if (t.estado === 'revision') s += 12;
  if (est === 'cuellos') { const st = stats(t.puesto_id); if (st.saturado) s += 85; else if (st.limite) s += 35; }
  else if (est === 'antiguas') s += Math.min(80, ((Date.now() - new Date(t.creado_at).getTime()) / 3600e3) * 4);
  return s;
}
const porPrioridad = (lista) => [...lista].sort((a, b) => puntaje(b) - puntaje(a) || a.id - b.id);
// "Mi día": primero el orden que eligió la persona (flechitas), después la prioridad automática
const porOrdenDelDia = (lista) => [...lista].sort((a, b) => (a.orden_manual ?? 1e6) - (b.orden_manual ?? 1e6) || puntaje(b) - puntaje(a) || a.id - b.id);

// ---------------------------------------------------------------------------
//  Sesión (login único del portal)
// ---------------------------------------------------------------------------
function guardarToken(t) { S.token = t; try { t ? localStorage.setItem('calidad_token', t) : localStorage.removeItem('calidad_token'); } catch { } }
function salir() { guardarToken(null); S.user = null; S.data = null; vistaLogin(); }

async function canjearAcceso() {
  const mPortal = location.hash.match(/^#portal(?:=(.+))?$/);
  if (mPortal) {
    const destino = mPortal[1] ? decodeURIComponent(mPortal[1]) : '';
    history.replaceState(null, '', location.pathname + location.search + destino);
    if (!S.token) { location.replace(PORTAL + '/#ir=' + ACCESO_APP); return 'redirigiendo'; }
    return;
  }
  const m = location.hash.match(/^#acceso=([\w-]+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    const res = await fetch(ACCESO_API + '/canjear', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: m[1], app: ACCESO_APP }),
    });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.error || 'No se pudo ingresar.');
    guardarToken(r.token);
    try {
      localStorage.setItem('herr_uid', String(r.usuario?.id || ''));
      localStorage.setItem('herr_portal', r.ve_portal === false ? '0' : '1');
    } catch (e2) { /* sin storage */ }
  } catch (e) {
    setTimeout(() => toast(e.message.includes('fetch') ? 'No se pudo conectar para ingresar. Volvé a entrar desde el portal.' : e.message, true), 400);
  }
}

function vistaLogin() {
  $('#app').innerHTML = `<div class="login">
    <div class="login-arte"><img src="logo-negro.png" alt="Lucciano's"><p class="login-sub">Calidad</p>
      <div class="login-txt"><h2>Tareas del equipo de Calidad, en un solo tablero.</h2><p>Cada puesto ve lo suyo, ordenado por riesgo y vencimiento. Al cerrar una tarea queda anotado cuánto tiempo llevó.</p></div>
      <div class="pasos"><span>${ICO.mas}Se carga</span><span>${ICO.play}Se ejecuta</span><span>${ICO.check}Se cierra</span><span>${ICO.clock}Se mide</span></div></div>
    <div class="login-form"><div class="caja">
      <h1>Ingresar</h1>
      <p>Entrá desde el portal de Herramientas, con tu usuario de Lucciano's.</p>
      <a class="btn btn-acento btn-grande" href="${PORTAL}/#ir=${ACCESO_APP}" style="text-decoration:none;justify-content:center">Ir al portal ${ICO.arrow}</a>
    </div></div></div>`;
}

// ---------------------------------------------------------------------------
//  Datos
// ---------------------------------------------------------------------------
async function cargarDatos(forzar = false) {
  if (!forzar && S.data && Date.now() - S.cargadoAt < 30e3) return S.data;
  if (soloAud()) { S.data = { tareas: [], puestos: [] }; S.mios = []; S.vis = []; S.cargadoAt = Date.now(); return S.data; }
  S.data = await api('/api/tablero');
  S.mios = S.data.mis_puestos || [];
  S.vis = S.data.ver_puestos || S.mios;
  S.cargadoAt = Date.now();
  pintarContadores();
  return S.data;
}
function aplicar(t) {
  if (!S.data || !t) return;
  const i = S.data.tareas.findIndex(x => x.id === t.id);
  if (t.archivada) { if (i >= 0) S.data.tareas.splice(i, 1); return; }
  if (i >= 0) S.data.tareas[i] = t; else S.data.tareas.unshift(t);
}
function repintar() { pintarContadores(); if (S.render) S.render(); }

// ---------------------------------------------------------------------------
//  Marco (barra lateral + barra superior + menú inferior) y router
// ---------------------------------------------------------------------------
const RUTAS = [
  { re: /^#\/tablero$/, v: vistaTablero, nav: 'tablero', miga: 'Trabajo / <b>Tablero</b>' },
  { re: /^#\/hoy$/, v: vistaHoy, nav: 'hoy', miga: 'Trabajo / <b>Mi día</b>' },
  { re: /^#\/tarea\/(\d+)$/, v: vistaTablero, nav: 'tablero', miga: 'Trabajo / <b>Tablero</b>' },
  { re: /^#\/historial$/, v: vistaHistorial, nav: 'historial', miga: 'Datos / <b>Historial</b>' },
  { re: /^#\/equipo$/, v: vistaEquipo, nav: 'equipo', miga: 'Datos / <b>Equipo y puestos</b>', admin: true },
  { re: /^#\/auditorias$/, v: vistaAuditorias, nav: 'auditorias', miga: 'Registros / <b>Auditorías y NC</b>' },
  { re: /^#\/auditoria\/(\d+)$/, v: vistaAuditoria, nav: 'auditorias', miga: 'Registros / <a href="#/auditorias">Auditorías y NC</a> / <b>Auditoría</b>' },
  { re: /^#\/retenciones$/, v: vistaRetenciones, nav: 'retenciones', miga: 'Registros / <b>Retenciones</b>' },
  { re: /^#\/retencion\/(\d+)$/, v: vistaRetenciones, nav: 'retenciones', miga: 'Registros / <b>Retenciones</b>' },
  { re: /^#\/guia$/, v: vistaGuia, nav: 'guia', miga: '<b>Guía de uso</b>' },
  { re: /^#\/cuenta$/, v: vistaMiCuenta, nav: '', miga: '<b>Mi cuenta</b>' },
];
const rutaInicial = () => soloAud() ? '#/auditorias' : (esAdmin() ? '#/tablero' : '#/hoy');

function shell(ruta) {
  const a = ruta.nav;
  const it = (k, ic, t, cnt = '') => `<a href="#/${k}" class="${k === a ? 'activo' : ''}" ${k === a ? 'aria-current="page"' : ''}>${ICO[ic]}<span>${t}</span>${cnt}</a>`;
  const rol = soloAud() ? AREA_AUD : S.ro ? 'Consulta' : esAdmin() ? 'Líder / Admin' : 'Equipo';
  const puestosTxt = S.mios.map(nombrePuesto).join(', ');
  return `<div class="app">
    <aside class="side">
      <a class="brand" href="${rutaInicial()}"><img src="logo-negro.png" alt="Lucciano's"><span>Calidad</span></a>
      <nav class="nav" aria-label="Secciones">
        ${soloAud() ? `<div class="grp-t">Registros</div>${it('auditorias', 'auditoria', 'Auditorías y NC')}` : `<div class="grp-t">Trabajo</div>
        ${it('tablero', 'tablero', 'Tablero', '<span class="cnt hot" data-cnt="criticas"></span>')}
        ${it('hoy', 'hoy', 'Mi día', '<span class="cnt" data-cnt="mias"></span>')}
        <div class="grp-t">Registros</div>
        ${it('auditorias', 'auditoria', 'Auditorías y NC', '<span class="cnt" data-cnt="verificar"></span>')}
        ${it('retenciones', 'escudo', 'Retenciones', '<span class="cnt hot" data-cnt="retenidos"></span>')}
        <div class="grp-t">Datos</div>
        ${it('historial', 'hist', 'Historial')}
        ${esAdmin() ? it('equipo', 'users', 'Equipo y puestos') : ''}
        <div class="grp-t">Ayuda</div>
        ${it('guia', 'libro', 'Guía de uso')}`}
      </nav>
      <div class="me"><a class="av" href="#/cuenta" title="Mi cuenta">${esc(iniciales(S.user.nombre))}</a>
        <a class="who" href="#/cuenta"><b>${esc(S.user.nombre)}</b><small>${esc(puestosTxt || rol)}</small></a>
        <div class="ibtns"><button class="ibtn" id="b-tema" title="Claro / oscuro" aria-label="Cambiar tema">${temaActual() === 'dark' ? ICO.sun : ICO.moon}</button><a class="ibtn" href="${PORTAL}" title="Volver al portal" aria-label="Volver al portal">${ICO.grid}</a></div></div>
    </aside>
    <div style="min-width:0">
      <header class="top"><img class="marca-m" src="logo-negro.png" alt="Lucciano's"><div class="crumbs">${ruta.miga}</div>
        <label class="buscar"${soloAud() ? ' hidden style="display:none"' : ''}>${ICO.search}<input id="buscar-global" placeholder="Buscar…" aria-label="Buscar tarea, lote, línea (Ctrl K)" title="Buscar tarea, lote, línea (Ctrl K)"></label>
        ${S.ro && !soloAud() ? '<span class="tag">Solo consulta</span>' : ''}
        <button class="ibtn" id="b-actualizar"${soloAud() ? ' style="margin-left:auto"' : ''} title="Actualizar" aria-label="Actualizar">${ICO.refresh}</button></header>
      <main id="vista" class="entra"><div class="vacio"><span class="cargando"></span></div></main>
    </div></div>
    <nav class="mnav" aria-label="Secciones">${soloAud() ? `<a href="#/auditorias" class="${a === 'auditorias' ? 'activo' : ''}">${ICO.auditoria}Auditorías y NC</a><a href="#/cuenta" class="${a === '' ? 'activo' : ''}">${ICO.users}Mi cuenta</a>` : `
      <a href="#/tablero" class="${a === 'tablero' ? 'activo' : ''}">${ICO.tablero}Tablero<span class="cnt hot" data-cnt="criticas"></span></a>
      <a href="#/hoy" class="${a === 'hoy' ? 'activo' : ''}">${ICO.hoy}Mi día<span class="cnt" data-cnt="mias"></span></a>
      ${puedeCargar() ? `<a href="#" data-acc="carga-rapida" class="mnav-mas">${ICO.mas}Cargar</a>` : ''}
      <a href="#/auditorias" class="${a === 'auditorias' || a === 'retenciones' ? 'activo' : ''}">${ICO.auditoria}Registros<span class="cnt hot" data-cnt="retenidos"></span></a>
      <a href="#/historial" class="${a === 'historial' ? 'activo' : ''}">${ICO.hist}Historial</a>
      ${esAdmin() ? `<a href="#/equipo" class="${a === 'equipo' ? 'activo' : ''}">${ICO.users}Equipo</a>` : ''}`}
    </nav>`;
}

function pintarContadores() {
  if (!S.data) return;
  const abiertas = S.data.tareas.filter(t => t.estado !== 'resuelto');
  const c = {
    criticas: abiertas.filter(t => t.urgencia === 'critica').length,
    mias: abiertas.filter(esMia).length,
  };
  c.retenidos = S.resumenReg?.retenciones_activas || 0;
  c.verificar = esAdmin() ? (S.resumenReg?.nc_para_verificar || 0) : 0;
  $$('[data-cnt]').forEach(x => { const n = c[x.dataset.cnt]; x.textContent = n ? n : ''; });
}
// 1.3: contadores de Registros (retenciones activas, NC para verificar)
async function cargarResumenReg() {
  if (soloAud()) return;
  try { S.resumenReg = await api('/api/resumen'); pintarContadores(); } catch { /* sin datos: sin contador */ }
}

async function router() {
  if (!S.token) return vistaLogin();
  let h = location.hash;
  let r = RUTAS.find(x => x.re.test(h));
  if (!r || (r.admin && !esAdmin()) || (soloAud() && !['auditorias', ''].includes(r.nav))) { h = rutaInicial(); history.replaceState(null, '', location.pathname + location.search + h); r = RUTAS.find(x => x.re.test(h)); }
  const m = h.match(r.re) || [];
  $('#app').innerHTML = shell(r);
  $('#b-actualizar').onclick = actualizar;
  $('#b-tema').onclick = alternarTema;
  const bg = $('#buscar-global');
  bg.value = S.f.q;
  bg.onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    S.f.q = bg.value.trim();
    if (location.hash === '#/tablero') { const f = $('#f-q'); if (f) f.value = S.f.q; S.render?.(); }
    else location.hash = '#/tablero';
  };
  S.render = null;
  window.scrollTo(0, 0);
  try { await r.v($('#vista'), ...m.slice(1)); pintarContadores(); }
  catch (e) {
    if (S.token && $('#vista')) {
      $('#vista').innerHTML = `<div class="panel panel-pad"><h2>No se pudo cargar</h2><p class="muted">${esc(e.message)}</p><button class="btn btn-acento" id="b-reint">${ICO.refresh}Reintentar</button></div>`;
      $('#b-reint').onclick = () => { S.data = null; router(); };
    }
  }
}

async function actualizar() {
  const b = $('#b-actualizar');
  if (b) b.classList.add('girando');
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg) { await reg.update().catch(() => null); if (reg.waiting || reg.installing) { location.reload(); return; } }
    await cargarDatos(true);
    await router();
    toast('Actualizado');
  } catch (e) { toast(e.message, true); }
  finally { const x = $('#b-actualizar'); if (x) x.classList.remove('girando'); }
}

async function iniciar() {
  if (await canjearAcceso() === 'redirigiendo') return;
  if (!S.token) return vistaLogin();
  try {
    const r = await api('/api/yo');
    S.user = r.usuario; S.ro = !!r.usuario.solo_lectura; S.mios = r.mis_puestos || []; S.vis = r.ver_puestos || S.mios;
    const sinNombres = !Object.keys(PERSONAS).length;
    cargarPersonas(() => { if (sinNombres && S.data && $('#modal').hidden) router(); });
    await cargarDatos(true);
    cargarResumenReg();
  } catch (e) { if (S.token) { $('#app').innerHTML = `<div class="vacio"><span class="grande">No se pudo conectar</span>${esc(e.message)}<p><button class="btn btn-acento" onclick="location.reload()">Reintentar</button></p></div>`; } return; }
  if (!location.hash || !RUTAS.some(x => x.re.test(location.hash))) history.replaceState(null, '', location.pathname + location.search + rutaInicial());
  await router();
}
window.addEventListener('hashchange', router);
document.addEventListener('DOMContentLoaded', iniciar);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { const b = $('#buscar-global'); if (b) { e.preventDefault(); b.focus(); b.select(); } }
});

// Refresco solo: si otra persona movió algo, se ve sin tocar nada (cada 3 minutos, o al volver a la pestaña)
async function refrescoSilencioso() {
  if (!S.token || !S.user || !S.data || document.visibilityState !== 'visible') return;
  if (!$('#modal').hidden) return;
  const act = document.activeElement;
  if (act && act.closest('#vista') && /INPUT|TEXTAREA|SELECT/.test(act.tagName)) return;
  if (!['#/tablero', '#/hoy'].includes(location.hash)) return;
  const antes = JSON.stringify(S.data.tareas);
  try { await cargarDatos(true); } catch { return; }
  if (JSON.stringify(S.data.tareas) !== antes) repintar();
}
setInterval(refrescoSilencioso, 180e3);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - S.cargadoAt > 60e3) refrescoSilencioso(); });

// ---------------------------------------------------------------------------
//  Piezas comunes
// ---------------------------------------------------------------------------
const badgeUrg = (u) => `<span class="urg u-${esc(u)}">${esc(URG[u]?.t || u)}</span>`;
const optsCategorias = (sel) => CATEGORIAS.map(c => `<option ${c === sel ? 'selected' : ''}>${esc(c)}</option>`).join('');
const optsUrg = (sel) => Object.entries(URG).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(v.largo)}</option>`).join('');
const optsEstados = (sel) => ESTADOS.map(e => `<option value="${e.id}" ${e.id === sel ? 'selected' : ''}>${esc(e.largo)}</option>`).join('');
// Puestos que esta persona puede elegir al cargar: la Líder todos; el equipo, los suyos
const puestosElegibles = () => (S.data?.puestos || []).filter(p => esAdmin() || S.mios.includes(p.id));
function optsPuestos(sel, { conCarga = false } = {}) {
  return puestosElegibles().map(p => {
    let extra = '';
    if (conCarga && esAdmin()) { const st = stats(p.id); extra = ` (${st.activas}/${st.max})${st.saturado ? ' · saturado' : st.limite ? ' · al límite' : ''}`; }
    return `<option value="${esc(p.id)}" ${p.id === sel ? 'selected' : ''}>${esc(p.corto)}${extra}</option>`;
  }).join('');
}
const avatarPuesto = (p, chico = false) => `<span class="av-p${chico ? ' chico' : ''}" style="--pc:${esc(p?.color || '#3a3933')}">${esc(iniciales(p?.corto || '?'))}</span>`;

function sinPuesto() {
  return `<div class="panel panel-pad aviso-puesto"><h2>Todavía no tenés un puesto asignado</h2>
    <p class="muted">Para ver y cargar tus tareas, la Líder de Calidad tiene que poner tu mail (<b>${esc(S.user.email)}</b>) en tu puesto, desde "Equipo y puestos".</p></div>`;
}

// Acciones sobre tareas (botones con data-acc en cualquier pantalla)
// 1.3.3: el cambio se ve al instante y se guarda por detrás; si el servidor lo rechaza, la tarea vuelve a como estaba
async function guardarTarea(id, cambios, { msg } = {}) {
  const t = tareaPorId(id), antes = t ? { ...t } : null;
  if (t) { Object.assign(t, cambios); repintar(); }
  if (msg) toast(msg);
  try {
    const r = await api('/api/tareas/' + id, { method: 'PUT', body: cambios });
    aplicar(r.tarea); repintar();
    return r.tarea;
  } catch (e) {
    if (t && antes) { for (const k of Object.keys(t)) delete t[k]; Object.assign(t, antes); repintar(); }
    throw new Error('No se guardó: ' + e.message);
  }
}
const tareaPorId = (id) => (S.data?.tareas || []).find(t => t.id === Number(id));

async function cambiarEstado(id, estado) {
  const t = tareaPorId(id);
  if (!t || t.estado === estado) return;
  if (estado === 'resuelto') return modalResolver(t);
  await guardarTarea(id, { estado }, { msg: t.estado === 'resuelto' ? 'Tarea reabierta' : `Pasó a "${nombreEstado(estado)}"` });
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-acc]');
  if (!el) return;
  const acc = el.dataset.acc, id = el.dataset.id;
  if (el.tagName === 'A') e.preventDefault();
  try {
    if (acc === 'carga-rapida') return modalCargaRapida();
    if (acc === 'nueva') return modalTarea(null, { puesto_id: el.dataset.puesto || '' });
    if (acc === 'editar') return modalTarea(tareaPorId(id));
    if (acc === 'resolver') return modalResolver(tareaPorId(id));
    if (acc === 'rebalancear') return modalRebalanceo();
    if (acc === 'estado') return await conBoton(el, () => cambiarEstado(id, el.dataset.v));
    if (acc === 'reabrir') return await conBoton(el, () => cambiarEstado(id, 'ejecucion'));
    if (acc === 'mover-vence') return await conBoton(el, () => guardarTarea(id, { vence: diaAR(Number(el.dataset.v)) }, { msg: el.dataset.v === '0' ? 'Ahora vence hoy' : 'Pasó para mañana' }));
    if (acc === 'filtro-puesto') { S.f.puesto = S.f.puesto === el.dataset.v ? '' : el.dataset.v; const s = $('#f-puesto'); if (s) s.value = S.f.puesto; return S.render?.(); }
    if (acc === 'col-movil') { S.colMovil = el.dataset.v; return S.render?.(); }
  } catch (err) { toast(err.message, true); }
});
document.addEventListener('change', async (e) => {
  const el = e.target;
  try {
    if (el.matches('[data-check]')) {
      el.disabled = true;
      await guardarTarea(el.dataset.id, { check_toggle: Number(el.dataset.check), check_valor: el.checked });
    } else if (el.matches('[data-derivar]')) {
      const p = puesto(el.value);
      await guardarTarea(el.dataset.derivar, { puesto_id: el.value }, { msg: `Derivada a ${p ? p.corto : 'otro puesto'}` });
    } else if (el.matches('[data-cambiar-estado]')) {
      const id = el.dataset.cambiarEstado, v = el.value;
      el.value = tareaPorId(id)?.estado || v;
      await cambiarEstado(id, v);
    }
  } catch (err) { toast(err.message, true); repintar(); }
});

// ---------------------------------------------------------------------------
//  TABLERO
// ---------------------------------------------------------------------------
function filtrar(lista) {
  const f = S.f, q = f.q.toLowerCase();
  return lista.filter(t => {
    if (f.puesto && !esDelPuesto(t, f.puesto)) return false;
    if (f.cat && t.categoria !== f.cat) return false;
    if (f.urg && t.urgencia !== f.urg) return false;
    if (f.criticas && t.urgencia !== 'critica') return false;
    if (f.saturados && !stats(t.puesto_id).saturado) return false;
    if (q && !`${t.titulo} ${t.categoria} ${t.notas || ''} ${nombrePuesto(t.puesto_id)}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

async function vistaTablero(el, idTarea) {
  await cargarDatos();
  const verRadar = esAdmin() || (S.vis || []).length > 1;
  const otros = esAdmin() ? [] : (S.vis || []).filter(id => !S.mios.includes(id));
  if (!esAdmin() && !S.mios.length) { el.innerHTML = sinPuesto(); return; }
  el.innerHTML = `
    <div class="encabezado">
      <div><h1>Tablero de Calidad</h1><p>${esAdmin() ? 'Pendientes de todo el equipo, ordenados por riesgo y vencimiento.' : (otros.length ? `Tus tareas y las de ${otros.map(nombrePuesto).join(', ')} (esas solo para mirar), ordenadas por riesgo y vencimiento.` : 'Las tareas de tu puesto, ordenadas por riesgo y vencimiento.')}</p></div>
      <div class="acciones">
        ${puedeCargar() ? `<button class="btn btn-acento" data-acc="carga-rapida">${ICO.rayo}Carga rápida</button><button class="btn" data-acc="nueva">${ICO.mas}Tarea detallada</button>` : ''}
        ${esAdmin() && !S.ro ? `<button class="btn" data-acc="rebalancear">${ICO.balanza}Rebalancear<span class="cnt hot" id="cnt-saturados"></span></button>` : ''}
        <button class="btn btn-ghost" id="b-csv" title="Bajar las tareas que se ven a Excel">${ICO.download}Excel</button>
      </div>
    </div>
    <section class="foco" id="foco"></section>
    ${verRadar ? `<section class="radar-cab"><h3>Carga por puesto</h3><span class="muted small">Tocá un puesto para filtrar. Semáforo por pendientes activos y urgencias críticas.</span></section><section class="radar" id="radar"></section>` : ''}
    <section class="panel">
      <div class="filtros barra-f">
        <div class="campo ancho"><label for="f-q">Buscar</label><div class="campo-buscar">${ICO.search}<input id="f-q" placeholder="Tarea, lote, línea…" value="${esc(S.f.q)}"></div></div>
        ${verRadar ? `<div class="campo"><label for="f-puesto">Puesto</label><select id="f-puesto"><option value="">Todos los puestos</option>${(S.data.puestos || []).filter(p => veoPuesto(p.id)).map(p => `<option value="${esc(p.id)}" ${p.id === S.f.puesto ? 'selected' : ''}>${esc(p.corto)}</option>`).join('')}</select></div>` : ''}
        <div class="campo"><label for="f-cat">Proceso</label><select id="f-cat"><option value="">Todos los procesos</option>${optsCategorias(S.f.cat)}</select></div>
        <div class="campo"><label for="f-urg">Urgencia</label><select id="f-urg"><option value="">Toda urgencia</option>${Object.entries(URG).map(([k, v]) => `<option value="${k}" ${k === S.f.urg ? 'selected' : ''}>${v.t}</option>`).join('')}</select></div>
        <div class="campo"><label for="f-est">Orden automático</label><select id="f-est">
          <option value="auto" ${S.estrategia === 'auto' ? 'selected' : ''}>Riesgo + vencimiento</option>
          <option value="cuellos" ${S.estrategia === 'cuellos' ? 'selected' : ''}>Descomprimir saturados</option>
          <option value="antiguas" ${S.estrategia === 'antiguas' ? 'selected' : ''}>Más antiguas primero</option></select></div>
      </div>
      <div class="barra-f2">
        <div class="toggles">
          <button class="tg ${S.f.criticas ? 'on' : ''}" id="tg-crit">${ICO.alert}Solo críticas</button>
          ${verRadar ? `<button class="tg ${S.f.saturados ? 'on' : ''}" id="tg-sat">Solo puestos saturados</button>` : ''}
          <button class="btn-link small hidden" id="b-limpiar">Limpiar filtros</button>
        </div>
        <span class="muted small" id="resumen-f"></span>
        <div class="seg-vista" role="group" aria-label="Vista">
          <button class="${S.modo === 'kanban' ? 'on' : ''}" data-modo="kanban">${ICO.tablero}Tablero</button>
          <button class="${S.modo === 'lista' ? 'on' : ''}" data-modo="lista">${ICO.lista}Lista</button>
        </div>
      </div>
    </section>
    <section id="board"></section>`;

  const fq = $('#f-q', el);
  fq.oninput = () => { S.f.q = fq.value.trim(); const g = $('#buscar-global'); if (g) g.value = S.f.q; pintar(); };
  $('#f-cat', el).onchange = (e) => { S.f.cat = e.target.value; pintar(); };
  $('#f-urg', el).onchange = (e) => { S.f.urg = e.target.value; pintar(); };
  if ($('#f-puesto', el)) $('#f-puesto', el).onchange = (e) => { S.f.puesto = e.target.value; pintar(); };
  $('#f-est', el).onchange = (e) => { S.estrategia = e.target.value; try { localStorage.setItem('calidad_estrategia', S.estrategia); } catch { } pintar(); toast('Prioridades reordenadas'); };
  $('#tg-crit', el).onclick = (e) => { S.f.criticas = !S.f.criticas; e.currentTarget.classList.toggle('on', S.f.criticas); pintar(); };
  if ($('#tg-sat', el)) $('#tg-sat', el).onclick = (e) => { S.f.saturados = !S.f.saturados; e.currentTarget.classList.toggle('on', S.f.saturados); pintar(); };
  $('#b-limpiar', el).onclick = () => { S.f = { q: '', puesto: '', cat: '', urg: '', criticas: false, saturados: false }; vistaTablero(el); };
  $$('[data-modo]', el).forEach(b => b.onclick = () => {
    S.modo = b.dataset.modo; try { localStorage.setItem('calidad_modo', S.modo); } catch { }
    $$('[data-modo]', el).forEach(x => x.classList.toggle('on', x === b)); pintar();
  });
  $('#b-csv', el).onclick = () => exportarCSV(filtrar(S.data.tareas), 'tablero');

  function pintar() {
    const todas = S.data.tareas;
    const lista = porPrioridad(filtrar(todas));
    pintarFoco(todas);
    if (verRadar) pintarRadar();
    const activas = lista.filter(t => t.estado !== 'resuelto');
    const criticas = activas.filter(t => t.urgencia === 'critica').length;
    const saturados = (S.data.puestos || []).filter(p => stats(p.id).saturado).length;
    $('#resumen-f').innerHTML = `${lista.length} tareas · ${activas.length} abiertas${criticas ? ` · <b class="txt-neg">${criticas} críticas</b>` : ''}${esAdmin() ? (saturados ? ` · <b class="txt-warn">${saturados} ${saturados === 1 ? 'puesto saturado' : 'puestos saturados'}</b>` : ' · carga equilibrada') : ''}`;
    const c = $('#cnt-saturados'); if (c) c.textContent = saturados || '';
    const hayFiltro = S.f.q || S.f.puesto || S.f.cat || S.f.urg || S.f.criticas || S.f.saturados;
    $('#b-limpiar').classList.toggle('hidden', !hayFiltro);
    const board = $('#board');
    if (S.modo === 'lista') board.innerHTML = tablaTareas(lista);
    else { board.innerHTML = kanban(lista); conectarArrastre(board); }
  }
  S.render = pintar;
  pintar();
  if (idTarea) {
    let t = tareaPorId(idTarea);
    if (!t) { try { t = (await api('/api/tareas/' + idTarea)).tarea; } catch (e) { toast(e.message, true); } }
    if (t) modalTarea(t);
    history.replaceState(null, '', location.pathname + location.search + '#/tablero');
  }
}

function pintarFoco(todas) {
  const caja = $('#foco');
  if (!caja) return;
  const abiertas = porPrioridad(todas.filter(t => t.estado !== 'resuelto' && (esAdmin() || esMia(t))));
  const top = abiertas.slice(0, 3);
  const rh = S.data.resueltas_hoy || { n: 0, horas: 0 };
  const fecha = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
  caja.innerHTML = `
    <div class="foco-cab"><div><h2>Foco del día</h2><span>${esc(fecha.charAt(0).toUpperCase() + fecha.slice(1))}</span></div>
      <span class="foco-res">${rh.n} ${rh.n === 1 ? 'resuelta' : 'resueltas'} hoy · ${fmtHoras(rh.horas)} reales</span></div>
    <div class="foco-grid">${top.length ? top.map((t, i) => {
      const v = etiquetaVence(t);
      const corre = ['ejecucion', 'revision'].includes(t.estado) ? ` · en curso ${fmtHoras(horasCorriendo(t))}` : '';
      return `<article class="foco-t u-${esc(t.urgencia)}">
        <div class="foco-n"><b>${i + 1}</b>${badgeUrg(t.urgencia)}<span class="vence ${v.cls}">${esc(v.txt)}</span></div>
        <h3>${esc(t.titulo)}</h3>
        <div class="foco-pie"><span>${esc(nombrePuesto(t.puesto_id))}${esc(corre)}</span>
          <span class="foco-acc"><button class="btn btn-chico btn-ghost" data-acc="editar" data-id="${t.id}">${puedeTocar(t) ? 'Editar' : 'Ver'}</button>
          ${puedeTocar(t) ? `<button class="btn btn-chico btn-acento" data-acc="resolver" data-id="${t.id}">${ICO.check}Cerrar y medir</button>` : ''}</span></div>
      </article>`;
    }).join('') : `<p class="foco-vacio">No hay pendientes abiertos. ${puedeCargar() ? 'Usá <b>Carga rápida</b> para sumar las tareas del turno.' : ''}</p>`}</div>`;
}

function pintarRadar() {
  const caja = $('#radar');
  if (!caja) return;
  const lista = (S.data.puestos || []).filter(p => veoPuesto(p.id));
  caja.innerHTML = lista.map(p => {
    const st = stats(p.id);
    const pct = Math.min(100, Math.round((st.activas / st.max) * 100));
    const est = st.saturado ? ['sat', 'Saturado'] : st.limite ? ['lim', 'Al límite'] : ['ok', 'Óptimo'];
    return `<button class="pz pz-${est[0]} ${S.f.puesto === p.id ? 'sel' : ''}" data-acc="filtro-puesto" data-v="${esc(p.id)}" title="${esc(p.nombre)}${p.email ? ' · ' + esc(p.email) : ''}">
      <span class="pz-cab">${avatarPuesto(p)}<span class="pz-n"><b>${esc(p.corto)}</b><small>${esc(p.area || '')}</small></span></span>
      <span class="pz-med"><span class="pz-est">${est[1]}</span><span class="pz-num"><b>${st.activas}</b> / ${st.max} activas</span></span>
      <span class="pz-bar"><i style="width:${pct}%"></i></span>
      <span class="pz-pie"><span>${ICO.clock}${fmtHoras(st.horas)} cerradas</span>${st.criticas ? `<b class="txt-neg">${st.criticas} crítica${st.criticas > 1 ? 's' : ''}</b>` : `<span>${st.resueltas} resueltas</span>`}</span>
    </button>`;
  }).join('');
}

function tarjeta(t, rank) {
  const v = etiquetaVence(t);
  const toca = puedeTocar(t), tilda = puedeTildar(t);
  const ck = t.checklist || [];
  const hechos = ck.filter(c => c.hecho).length;
  let tiempo = '';
  if (t.estado === 'resuelto') tiempo = `<span class="tiempo ok">${ICO.clock}${fmtHoras(t.horas)} real</span>`;
  else if (['ejecucion', 'revision'].includes(t.estado)) tiempo = `<span class="tiempo">${ICO.clock}${fmtHoras(horasCorriendo(t))}</span>`;
  const siguiente = !toca ? '' : t.estado === 'resuelto'
    ? `<button class="btn btn-chico" data-acc="reabrir" data-id="${t.id}">Reabrir</button>`
    : `${t.estado === 'pendiente' ? `<button class="btn btn-chico btn-ghost" data-acc="estado" data-v="ejecucion" data-id="${t.id}" title="Empezar">${ICO.play}<span class="solo-ancho">Empezar</span></button>` : ''}
       ${t.estado === 'ejecucion' ? `<button class="btn btn-chico btn-ghost" data-acc="estado" data-v="revision" data-id="${t.id}">A revisión</button>` : ''}
       <button class="btn btn-chico btn-acento" data-acc="resolver" data-id="${t.id}">${ICO.check}Resolver</button>`;
  const responsable = esAdmin() && toca
    ? `<select class="derivar" data-derivar="${t.id}" aria-label="Derivar a otro puesto">${optsPuestos(t.puesto_id, { conCarga: true })}</select>`
    : `<span class="resp">${avatarPuesto(puesto(t.puesto_id), true)}${esc(nombrePuesto(t.puesto_id))}</span>`;
  const conPart = `<span class="resp-y-part">${responsable}${chipsParticipantes(t)}</span>`;
  return `<article class="tj u-${esc(t.urgencia)} ${v.cls === 'vencida' ? 'es-vencida' : ''}" data-id="${t.id}" ${toca ? 'draggable="true"' : ''}>
    <div class="tj-cab"><span class="rk">${rank}</span>${badgeUrg(t.urgencia)}<span class="cat">${esc(t.categoria)}</span>
      <button class="ibtn chico" data-acc="editar" data-id="${t.id}" title="${toca ? 'Editar' : 'Ver detalle'}" aria-label="Editar">${ICO.edit}</button></div>
    <h4>${esc(t.titulo)}</h4>
    ${t.notas ? `<p class="tj-notas">${esc(t.notas)}</p>` : ''}
    ${ck.length ? `<div class="tj-ck"><div class="tj-ck-cab"><span>Checklist</span><b class="${hechos === ck.length ? 'txt-pos' : ''}">${hechos}/${ck.length}</b></div>
      ${ck.map((c, i) => `<label class="ck-it ${c.hecho ? 'hecho' : ''}"><input type="checkbox" data-check="${i}" data-id="${t.id}" ${c.hecho ? 'checked' : ''} ${tilda && t.estado !== 'resuelto' ? '' : 'disabled'}><span>${esc(c.texto)}</span>${quienTildo(c)}</label>`).join('')}</div>` : ''}
    <div class="tj-vence"><span class="vence ${v.cls}">${esc(v.txt)}</span>
      ${toca && t.estado !== 'resuelto' ? `<button class="mini" data-acc="mover-vence" data-v="0" data-id="${t.id}" title="Que venza hoy">Hoy</button><button class="mini" data-acc="mover-vence" data-v="1" data-id="${t.id}" title="Pasar para mañana">Mañana</button>` : ''}
      ${tiempo}</div>
    <div class="tj-pie">${conPart}<span class="tj-acc">${siguiente}</span></div>
  </article>`;
}

function kanban(lista) {
  const cols = ESTADOS.map(e => ({ ...e, ts: lista.filter(t => t.estado === e.id) }));
  const horasRes = cols[3].ts.reduce((a, t) => a + (Number(t.horas) || 0), 0);
  return `<div class="kb-tabs" role="tablist">${cols.map(c => `<button class="${S.colMovil === c.id ? 'on' : ''}" data-acc="col-movil" data-v="${c.id}">${esc(c.t)}<b>${c.ts.length}</b></button>`).join('')}</div>
  <div class="kanban">${cols.map(c => `
    <section class="col col-${c.id} ${S.colMovil === c.id ? 'movil-on' : ''}" data-col="${c.id}">
      <div class="col-cab"><span class="punto"></span><h3>${esc(c.largo)}</h3><b>${c.ts.length}</b>${c.id === 'resuelto' ? `<small>${fmtHoras(horasRes)} reales</small>` : ''}</div>
      <div class="col-cuerpo">${c.ts.length ? c.ts.map((t, i) => tarjeta(t, i + 1)).join('') : '<div class="col-vacia">Sin tareas en esta etapa</div>'}</div>
    </section>`).join('')}</div>`;
}

function conectarArrastre(board) {
  let arrastrada = null;
  $$('.tj[draggable="true"]', board).forEach(c => {
    c.addEventListener('dragstart', (e) => { arrastrada = c.dataset.id; c.classList.add('arrastrando'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', arrastrada); });
    c.addEventListener('dragend', () => { c.classList.remove('arrastrando'); $$('.col', board).forEach(x => x.classList.remove('sobre')); });
  });
  $$('.col', board).forEach(col => {
    col.addEventListener('dragover', (e) => { if (!arrastrada) return; e.preventDefault(); col.classList.add('sobre'); });
    col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('sobre'); });
    col.addEventListener('drop', async (e) => {
      e.preventDefault(); col.classList.remove('sobre');
      const id = arrastrada; arrastrada = null;
      if (id) try { await cambiarEstado(id, col.dataset.col); } catch (err) { toast(err.message, true); }
    });
  });
}

function tablaTareas(lista) {
  if (!lista.length) return '<div class="panel"><div class="vacio">No hay tareas que coincidan con los filtros.</div></div>';
  return `<div class="panel"><div class="tabla-wrap"><table class="tabla-t">
    <thead><tr><th>Tarea</th><th>Responsable</th><th>Urgencia</th><th>Estado</th><th>Avance</th><th>Tiempo real</th><th>Vence</th><th></th></tr></thead>
    <tbody>${lista.map(t => {
      const toca = puedeTocar(t), ck = t.checklist || [], v = etiquetaVence(t);
      const tiempo = t.estado === 'resuelto' ? `<b class="txt-pos">${fmtHoras(t.horas)}</b>` : t.iniciado_at ? `<span class="txt-info">${fmtHoras(horasCorriendo(t))} (en curso)</span>` : '<span class="muted">—</span>';
      return `<tr>
        <td><b>${esc(t.titulo)}</b><span class="sub-celda">${esc(t.categoria)}</span></td>
        <td>${esAdmin() && toca ? `<select class="derivar" data-derivar="${t.id}">${optsPuestos(t.puesto_id)}</select>` : esc(nombrePuesto(t.puesto_id))}${partDe(t).length ? `<span class="sub-celda">+ ${esc(partDe(t).map(nombrePuesto).join(', '))}</span>` : ''}</td>
        <td>${badgeUrg(t.urgencia)}</td>
        <td>${toca ? `<select data-cambiar-estado="${t.id}">${ESTADOS.map(e => `<option value="${e.id}" ${e.id === t.estado ? 'selected' : ''}>${e.t}</option>`).join('')}</select>` : esc(nombreEstado(t.estado))}</td>
        <td>${ck.length ? `${ck.filter(c => c.hecho).length}/${ck.length}` : '—'}</td>
        <td>${tiempo}</td>
        <td><span class="vence ${v.cls}">${esc(v.txt)}</span></td>
        <td class="num"><button class="btn btn-chico" data-acc="editar" data-id="${t.id}">${toca ? 'Editar' : 'Ver'}</button>
          ${toca && t.estado !== 'resuelto' ? `<button class="btn btn-chico btn-acento" data-acc="resolver" data-id="${t.id}">Cerrar</button>` : ''}</td>
      </tr>`;
    }).join('')}</tbody></table></div></div>`;
}

// ---------------------------------------------------------------------------
//  MI DÍA (hoja de ruta por puesto, pensada para el celular)
// ---------------------------------------------------------------------------
async function vistaHoy(el) {
  await cargarDatos();
  const elegibles = (S.data.puestos || []).filter(p => veoPuesto(p.id));
  if (!esAdmin() && !S.mios.length) { el.innerHTML = sinPuesto(); return; }
  if (!S.hoyPuesto || !elegibles.some(p => p.id === S.hoyPuesto)) S.hoyPuesto = S.mios[0] || elegibles[0]?.id;
  const p = puesto(S.hoyPuesto);
  const toca = !S.ro && (esAdmin() || S.mios.includes(S.hoyPuesto));
  el.innerHTML = `
    <div class="encabezado">
      <div><h1>Mi día</h1><p>Hoja de ruta del puesto, en el orden en que conviene hacerla. Cada tilde se ve al instante en el tablero.</p></div>
      ${elegibles.length > 1 ? `<div class="campo" style="margin:0;min-width:220px"><label for="h-puesto">Puesto</label><select id="h-puesto">${elegibles.map(x => `<option value="${esc(x.id)}" ${x.id === S.hoyPuesto ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select></div>` : ''}
    </div>
    <section class="hoy-cab panel">
      <div class="hoy-quien">${avatarPuesto(p)}<div><b>${esc(p?.nombre || '')}</b><small>${esc(p?.area || '')}</small>${!toca && !S.ro ? '<span class="tag solo-mirar">Solo para mirar</span>' : ''}</div></div>
      <div class="hoy-prog" id="h-prog"></div>
      <div class="hoy-acc">
        ${toca ? `<button class="btn btn-acento" data-acc="nueva" data-puesto="${esc(S.hoyPuesto)}">${ICO.mas}Agregar pendiente</button>
          <button class="btn" id="b-rutina">${ICO.rayo}Cargar rutina del turno</button>` : ''}
        <button class="btn btn-ghost" id="b-wpp">${ICO.copy}Copiar para WhatsApp</button>
      </div>
    </section>
    <section id="h-lista" class="hoy-lista"></section>`;
  if ($('#h-puesto', el)) $('#h-puesto', el).onchange = (e) => { S.hoyPuesto = e.target.value; vistaHoy(el); };
  if ($('#b-rutina', el)) $('#b-rutina', el).onclick = (e) => conBoton(e.currentTarget, async () => {
    const r = await api('/api/rutina', { method: 'POST', body: { puesto_id: S.hoyPuesto } });
    if (!r.agregadas) return toast('La rutina de hoy ya estaba cargada para este puesto');
    await cargarDatos(true); repintar();
    toast(`${r.agregadas} controles del turno cargados`);
  });
  $('#b-wpp', el).onclick = () => copiarWhatsApp(S.hoyPuesto);

  function pintar() {
    const ts = S.data.tareas.filter(t => esDelPuesto(t, S.hoyPuesto));
    const activas = porOrdenDelDia(ts.filter(t => t.estado !== 'resuelto'));
    const cerradas = ts.filter(t => t.estado === 'resuelto').sort((a, b) => String(b.resuelto_at).localeCompare(String(a.resuelto_at)));
    const total = ts.reduce((a, t) => a + Math.max(1, (t.checklist || []).length), 0);
    const hechos = ts.reduce((a, t) => a + (t.estado === 'resuelto' ? Math.max(1, (t.checklist || []).length) : (t.checklist || []).filter(c => c.hecho).length), 0);
    const pct = total ? Math.round(hechos / total * 100) : 0;
    $('#h-prog').innerHTML = `<div class="hoy-prog-t"><span>Avance del puesto</span><b>${hechos} / ${total} controles · ${pct}%</b></div><div class="prog"><i style="width:${pct}%"></i></div>`;
    const lista = $('#h-lista');
    if (!ts.length) {
      lista.innerHTML = `<div class="panel"><div class="vacio"><span class="grande">Sin pendientes</span>${toca ? 'Tocá <b>Cargar rutina del turno</b> para sumar los controles diarios, o agregá un pendiente.' : 'Este puesto no tiene tareas abiertas.'}</div></div>`;
      return;
    }
    lista.innerHTML = activas.map((t, i) => pasoHoy(t, i, activas.length, toca)).join('') +
      (cerradas.length ? `<h3 class="hoy-sep">Cerradas (${cerradas.length})</h3>` + cerradas.map(t => pasoHoy(t, -1, 0, toca)).join('') : '');
    $$('[data-subir]', lista).forEach(b => b.onclick = () => moverOrden(activas, Number(b.dataset.subir), -1));
    $$('[data-bajar]', lista).forEach(b => b.onclick = () => moverOrden(activas, Number(b.dataset.bajar), 1));
    $$('form[data-agregar]', lista).forEach(f => f.onsubmit = (e) => {
      e.preventDefault();
      const inp = $('input', f), texto = inp.value.trim();
      if (!texto) return;
      conBoton($('button', f), async () => { await guardarTarea(f.dataset.agregar, { check_agregar: texto }); });
    });
  }
  S.render = pintar;
  pintar();
}

function pasoHoy(t, i, n, toca) {
  const cerrada = t.estado === 'resuelto';
  const v = etiquetaVence(t);
  const ck = t.checklist || [];
  const puede = toca && puedeTocar(t);
  const puedeCk = toca && puedeTildar(t);
  const ajena = t.puesto_id !== S.hoyPuesto;
  return `<article class="paso u-${esc(t.urgencia)} ${cerrada ? 'cerrada' : ''}">
    <div class="paso-cab">
      <span class="paso-n">${cerrada ? ICO.check : i + 1}</span>
      <div class="paso-t"><h4>${esc(t.titulo)}</h4>
        <span class="paso-meta">${badgeUrg(t.urgencia)}<span>${esc(t.categoria)}</span><span class="vence ${v.cls}">${esc(v.txt)}</span>
        ${t.estado === 'ejecucion' || t.estado === 'revision' ? `<span class="tiempo">${ICO.clock}${esc(nombreEstado(t.estado))} · ${fmtHoras(horasCorriendo(t))}</span>` : ''}
        ${cerrada ? `<span class="tiempo ok">${ICO.clock}${fmtHoras(t.horas)}</span>` : ''}
        ${ajena ? `<span class="tag">Participás · responsable: ${esc(nombrePuesto(t.puesto_id))}</span>` : partDe(t).length ? `<span class="tag">Con ${esc(partDe(t).map(nombrePuesto).join(', '))}</span>` : ''}</span></div>
      <div class="paso-acc">
        <button class="ibtn" data-acc="editar" data-id="${t.id}" title="Detalle" aria-label="Detalle">${ICO.edit}</button>
      </div>
    </div>
    ${t.notas ? `<p class="paso-notas">${esc(t.notas)}</p>` : ''}
    ${ck.length || (puedeCk && !cerrada) ? `<div class="paso-ck">
      ${ck.map((c, k) => `<label class="ck-it grande ${c.hecho ? 'hecho' : ''}"><input type="checkbox" data-check="${k}" data-id="${t.id}" ${c.hecho ? 'checked' : ''} ${puedeCk && !cerrada ? '' : 'disabled'}><span>${esc(c.texto)}</span>${quienTildo(c)}</label>`).join('')}
      ${puedeCk && !cerrada ? `<form class="ck-nuevo" data-agregar="${t.id}"><input placeholder="Agregar punto de control…" maxlength="200" aria-label="Nuevo punto de control"><button class="btn btn-chico" type="submit">${ICO.mas}Sumar</button></form>` : ''}
    </div>` : ''}
    ${puede ? `<div class="paso-pie">${!cerrada && n > 1 ? `<span class="paso-orden"><button class="ibtn" data-subir="${t.id}" title="Hacerla antes" aria-label="Subir" ${i === 0 ? 'disabled' : ''}>${ICO.up}</button><button class="ibtn" data-bajar="${t.id}" title="Hacerla después" aria-label="Bajar" ${i === n - 1 ? 'disabled' : ''}>${ICO.down}</button></span>` : ''}${cerrada
      ? `<button class="btn btn-chico" data-acc="reabrir" data-id="${t.id}">Reabrir</button>`
      : `${t.estado === 'pendiente' ? `<button class="btn btn-chico" data-acc="estado" data-v="ejecucion" data-id="${t.id}">${ICO.play}Empezar</button>` : ''}
         ${t.estado === 'ejecucion' ? `<button class="btn btn-chico" data-acc="estado" data-v="revision" data-id="${t.id}">Pasar a revisión</button>` : ''}
         <button class="btn btn-acento" data-acc="resolver" data-id="${t.id}">${ICO.check}Completar tarea</button>`}</div>` : ''}
  </article>`;
}

async function moverOrden(activas, id, dir) {
  const ids = activas.map(t => t.id);
  const i = ids.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  ids.forEach((x, k) => { const t = tareaPorId(x); if (t) t.orden_manual = k; });
  repintar();
  try { await api('/api/tareas/orden', { method: 'POST', body: { ids } }); }
  catch (e) { toast(e.message, true); await cargarDatos(true); repintar(); }
}

async function copiarWhatsApp(pid) {
  const p = puesto(pid);
  const ts = S.data.tareas.filter(t => t.puesto_id === pid);
  if (!ts.length) return toast('No hay tareas para copiar en este puesto', true);
  const orden = [...porOrdenDelDia(ts.filter(t => t.estado !== 'resuelto')), ...ts.filter(t => t.estado === 'resuelto')];
  const lineas = [`📋 *HOJA DE RUTA CALIDAD · ${String(p?.nombre || '').toUpperCase()}*`, `📅 ${new Date().toLocaleDateString('es-AR')}`, ''];
  orden.forEach((t, i) => {
    const ico = t.estado === 'resuelto' ? '✅' : t.urgencia === 'critica' ? '🔴' : t.urgencia === 'alta' ? '🟠' : '🔵';
    lineas.push(`${ico} *${i + 1}. ${t.titulo}* (${URG[t.urgencia]?.t || t.urgencia})`);
    (t.checklist || []).forEach(c => lineas.push(`   ${c.hecho ? '☑' : '⬜'} ${c.texto}`));
    lineas.push('');
  });
  const texto = lineas.join('\n');
  try { await navigator.clipboard.writeText(texto); }
  catch {
    const ta = document.createElement('textarea'); ta.value = texto; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
  }
  toast('Listado copiado: pegalo en WhatsApp');
}

// ---------------------------------------------------------------------------
//  HISTORIAL (tareas resueltas, con el tiempo que llevaron)
// ---------------------------------------------------------------------------
async function vistaHistorial(el) {
  await cargarDatos();
  const elegibles = (S.data.puestos || []).filter(p => veoPuesto(p.id));
  const F = S.fh || (S.fh = { desde: diaAR(-30), hasta: hoy(), puesto: '', q: '' });
  el.innerHTML = `
    <div class="encabezado"><div><h1>Historial</h1><p>Tareas cerradas y el tiempo real que llevó cada una.</p></div>
      <div class="acciones"><button class="btn" id="b-hcsv">${ICO.download}Bajar a Excel</button></div></div>
    <section class="panel"><form class="filtros" id="f-h">
      <div class="campo"><label for="h-d">Desde</label><input type="date" id="h-d" value="${F.desde}"></div>
      <div class="campo"><label for="h-h">Hasta</label><input type="date" id="h-h" value="${F.hasta}"></div>
      ${elegibles.length > 1 ? `<div class="campo"><label for="h-p">Puesto</label><select id="h-p"><option value="">Todos</option>${elegibles.map(p => `<option value="${esc(p.id)}" ${p.id === F.puesto ? 'selected' : ''}>${esc(p.corto)}</option>`).join('')}</select></div>` : ''}
      <div class="campo ancho"><label for="h-q">Buscar</label><input id="h-q" value="${esc(F.q)}" placeholder="Tarea o comentario de cierre"></div>
      <div class="campo"><button class="btn btn-negro" type="submit">Ver</button></div>
    </form><div id="h-res"><div class="vacio"><span class="cargando"></span></div></div></section>`;
  let ultimo = [];
  const buscar = async () => {
    F.desde = $('#h-d').value; F.hasta = $('#h-h').value; F.puesto = $('#h-p')?.value || ''; F.q = $('#h-q').value.trim();
    const qs = new URLSearchParams({ desde: F.desde, hasta: F.hasta, puesto: F.puesto, q: F.q });
    const r = await api('/api/historial?' + qs);
    ultimo = r.tareas || [];
    const horas = ultimo.reduce((a, t) => a + (Number(t.horas) || 0), 0);
    const por = {};
    ultimo.forEach(t => { const x = por[t.puesto_id] || (por[t.puesto_id] = { n: 0, h: 0 }); x.n++; x.h += Number(t.horas) || 0; });
    $('#h-res').innerHTML = `
      <div class="kpis h-kpis">
        <div class="kpi"><div class="et">Tareas cerradas</div><div class="val">${ultimo.length}${ultimo.length >= (r.limite || 300) ? '+' : ''}</div></div>
        <div class="kpi"><div class="et">Tiempo real total</div><div class="val">${fmtHoras(horas)}</div></div>
        <div class="kpi"><div class="et">Promedio por tarea</div><div class="val">${ultimo.length ? fmtHoras(horas / ultimo.length) : '—'}</div></div>
      </div>
      ${Object.keys(por).length > 1 ? `<div class="h-puestos">${Object.entries(por).sort((a, b) => b[1].h - a[1].h).map(([pid, x]) => `<div class="h-pz">${avatarPuesto(puesto(pid), true)}<b>${esc(nombrePuesto(pid))}</b><span>${x.n} ${x.n === 1 ? 'tarea' : 'tareas'} · ${fmtHoras(x.h)}</span></div>`).join('')}</div>` : ''}
      ${ultimo.length ? `<div class="tabla-wrap"><table><thead><tr><th>Cerrada</th><th>Tarea</th><th>Puesto</th><th>Urgencia</th><th class="num">Tiempo real</th><th>Cierre</th></tr></thead><tbody>
        ${ultimo.map(t => `<tr class="click" data-ver="${t.id}"><td class="mono">${fmtFH(t.resuelto_at)}</td><td><b>${esc(t.titulo)}</b><span class="sub-celda">${esc(t.categoria)}</span></td>
          <td>${esc(nombrePuesto(t.puesto_id))}</td><td>${badgeUrg(t.urgencia)}</td><td class="num"><b>${fmtHoras(t.horas)}</b></td><td class="h-cierre">${esc(t.cierre_nota || '')}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="vacio">No hay tareas cerradas en ese período.</div>'}`;
    $$('[data-ver]', $('#h-res')).forEach(tr => tr.onclick = () => modalTarea(ultimo.find(t => t.id === Number(tr.dataset.ver))));
  };
  $('#f-h').onsubmit = (e) => { e.preventDefault(); buscar().catch(err => toast(err.message, true)); };
  $('#b-hcsv').onclick = () => exportarCSV(ultimo, 'historial');
  await buscar();
}

// ---------------------------------------------------------------------------
//  EQUIPO Y PUESTOS (Líder)
// ---------------------------------------------------------------------------
async function vistaEquipo(el) {
  const r = await api('/api/puestos');
  let lista = r.puestos.map(p => ({ ...p }));
  const ro = S.ro;
  el.innerHTML = `
    <div class="encabezado"><div><h1>Equipo y puestos</h1><p>Cada puesto tiene su responsable (el mail con el que entra a Herramientas) y un máximo de pendientes simultáneos. El semáforo del tablero se calcula con ese máximo.</p></div></div>
    <section class="panel"><div class="panel-titulo"><h2>Puestos</h2>${ro ? '' : `<button class="btn btn-chico" id="b-mas-p">${ICO.mas}Agregar puesto</button>`}</div>
      <div id="lista-p" class="lista-p"></div>
      ${ro ? '' : `<div class="panel-pad acciones" style="justify-content:flex-end;border-top:1px solid var(--line)"><button class="btn btn-acento" id="b-guardar-p">${ICO.check}Guardar cambios</button></div>`}
    </section>
    <p class="ayuda" style="margin:10px 4px 22px">Para que alguien vea su puesto, además tiene que tener acceso a <b>Calidad</b> en "Administrar usuarios" del portal (rol <b>Equipo</b>; la Líder, rol <b>Admin</b>). Si dos personas comparten puesto, separá los mails con coma.</p>
    ${ro ? '' : `<section class="panel"><div class="panel-titulo"><h2>Datos</h2></div><div class="panel-pad datos-acc">
      <div><b>Cerrar el día</b><p class="muted small">Saca del tablero las tareas resueltas (siguen en el Historial). Las resueltas hace más de una semana se quitan automáticamente.</p><button class="btn" id="b-archivar">${ICO.archive}Archivar resueltas</button></div>
      <div><b>Traer el tablero anterior</b><p class="muted small">En el tablero viejo (Google Sites), "Rutina &amp; Datos" → "Respaldo completo JSON". Subí acá ese archivo: se cargan sus tareas.</p><label class="btn">${ICO.upload}Subir respaldo JSON<input type="file" accept=".json,application/json" id="f-json" hidden></label></div>
    </div></section>`}`;

  const pintar = () => {
    $('#lista-p').innerHTML = lista.map((p, i) => `
      <div class="fila-p ${p.activo === false ? 'inactivo' : ''}" data-i="${i}">
        <div class="fp-av">${avatarPuesto(p)}<input type="color" value="${esc(p.color || '#3a3933')}" data-f="color" ${ro ? 'disabled' : ''} title="Color" aria-label="Color"></div>
        <div class="campo"><label>Nombre del puesto</label><input data-f="nombre" value="${esc(p.nombre)}" maxlength="80" ${ro ? 'disabled' : ''}></div>
        <div class="campo"><label>Nombre corto</label><input data-f="corto" value="${esc(p.corto)}" maxlength="30" ${ro ? 'disabled' : ''}></div>
        <div class="campo"><label>Área / turno</label><input data-f="area" value="${esc(p.area || '')}" maxlength="80" ${ro ? 'disabled' : ''}></div>
        <div class="campo fp-mail"><label>Mail de la persona</label><input data-f="email" type="text" inputmode="email" value="${esc(p.email || '')}" placeholder="nombre@luccianos.com.ar" ${ro ? 'disabled' : ''}></div>
        <div class="campo fp-max"><label>Máx. activas</label><input data-f="max_activas" type="number" min="1" max="20" value="${p.max_activas}" ${ro ? 'disabled' : ''}></div>
        <div class="fp-hab"><label>Procesos que domina <span class="muted">(para sugerir derivaciones)</span></label><div class="chips">${CATEGORIAS.map(c => `<label class="chip-ck"><input type="checkbox" data-hab="${esc(c)}" ${(p.habilidades || []).includes(c) ? 'checked' : ''} ${ro ? 'disabled' : ''}>${esc(c)}</label>`).join('')}</div></div>
        <div class="fp-hab"><label>También puede ver el trabajo de <span class="muted">(solo para mirar, no lo puede modificar)</span></label><div class="chips">${lista.filter(o => o.id && o.id !== p.id).map(o => `<label class="chip-ck"><input type="checkbox" data-ve="${esc(o.id)}" ${(p.ve || []).includes(o.id) ? 'checked' : ''} ${ro ? 'disabled' : ''}>${esc(o.corto)}</label>`).join('') || '<span class="muted small">Guardá los puestos nuevos para poder elegirlos acá.</span>'}</div></div>
        <label class="check fp-act"><input type="checkbox" data-f="activo" ${p.activo !== false ? 'checked' : ''} ${ro ? 'disabled' : ''}>Activo</label>
      </div>`).join('');
    $$('.fila-p', $('#lista-p')).forEach(f => {
      const i = Number(f.dataset.i);
      $$('[data-f]', f).forEach(inp => inp.oninput = inp.onchange = () => {
        const k = inp.dataset.f;
        lista[i][k] = inp.type === 'checkbox' ? inp.checked : inp.value;
        if (k === 'color' || k === 'corto') $('.av-p', f).outerHTML = avatarPuesto(lista[i]);
      });
      $$('[data-ve]', f).forEach(inp => inp.onchange = () => {
        const v = new Set(lista[i].ve || []);
        inp.checked ? v.add(inp.dataset.ve) : v.delete(inp.dataset.ve);
        lista[i].ve = [...v];
      });
      $$('[data-hab]', f).forEach(inp => inp.onchange = () => {
        const h = new Set(lista[i].habilidades || []);
        inp.checked ? h.add(inp.dataset.hab) : h.delete(inp.dataset.hab);
        lista[i].habilidades = [...h];
      });
    });
  };
  pintar();
  if (ro) return;
  $('#b-mas-p').onclick = () => { lista.push({ id: '', nombre: 'Nuevo puesto', corto: 'Nuevo', area: '', email: '', max_activas: 3, color: '#4f7a28', habilidades: [], ve: [], activo: true }); pintar(); $$('.fila-p').pop()?.querySelector('[data-f="nombre"]')?.select(); };
  $('#b-guardar-p').onclick = (e) => conBoton(e.currentTarget, async () => {
    const r2 = await api('/api/puestos', { method: 'PUT', body: { puestos: lista } });
    lista = r2.puestos.map(p => ({ ...p }));
    pintar();
    await cargarDatos(true);
    toast('Puestos guardados');
  });
  $('#b-archivar').onclick = (e) => conBoton(e.currentTarget, async () => {
    if (!(await confirmar('Las tareas resueltas salen del tablero y quedan en el Historial.', { boton: 'Archivar' }))) return;
    const r2 = await api('/api/archivar', { method: 'POST' });
    await cargarDatos(true);
    toast(r2.archivadas ? `${r2.archivadas} tareas archivadas` : 'No había tareas resueltas para archivar');
  });
  $('#f-json').onchange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const n = Array.isArray(data.tasks) ? data.tasks.length : 0;
      if (!n) throw new Error('El archivo no tiene tareas del tablero anterior.');
      if (!(await confirmar(`Se van a cargar ${n} tareas del tablero anterior. Si ya lo subiste antes, se duplican.`, { boton: 'Cargar' }))) return;
      const r2 = await api('/api/importar', { method: 'POST', body: { team: data.team || [], tasks: data.tasks } });
      await cargarDatos(true);
      toast(`Listo: ${r2.tareas} tareas cargadas${r2.puestos ? ` y ${r2.puestos} puestos nuevos` : ''}`);
    } catch (err) { toast(err.message.includes('JSON') ? 'Ese archivo no es un respaldo válido.' : err.message, true); }
  };
}

// ---------------------------------------------------------------------------
//  MODAL: tarea (nueva / editar / ver)
// ---------------------------------------------------------------------------
function modalTarea(t, def = {}) {
  if (!t && !puedeCargar()) return;
  const nueva = !t;
  const toca = nueva ? puedeCargar() : puedeTocar(t);
  const x = t || { titulo: '', categoria: CATEGORIAS[0], puesto_id: def.puesto_id || (puestosElegibles().some(p => p.id === S.f.puesto) ? S.f.puesto : '') || S.mios[0] || puestosElegibles()[0]?.id, urgencia: 'media', vence: hoy(), estado: 'pendiente', checklist: [], notas: '' };
  const dis = toca ? '' : 'disabled';
  const elegibles = puestosElegibles();
  const puestoCampo = esAdmin() || elegibles.length > 1
    ? `<select id="t-puesto" ${dis}>${optsPuestos(x.puesto_id, { conCarga: true })}${!elegibles.some(p => p.id === x.puesto_id) ? `<option value="${esc(x.puesto_id)}" selected>${esc(nombrePuesto(x.puesto_id))}</option>` : ''}</select><p class="ayuda" id="t-carga"></p>`
    : `<input value="${esc(nombrePuesto(x.puesto_id))}" disabled><input type="hidden" id="t-puesto" value="${esc(x.puesto_id)}">`;
  modal(`<h2>${nueva ? 'Nueva tarea de calidad' : toca ? 'Editar tarea' : 'Detalle de la tarea'}</h2>
    <form id="f-tarea">
      <div class="campo"><label for="t-tit">Tarea *</label><input id="t-tit" required maxlength="200" value="${esc(x.titulo)}" placeholder="Ej. Verificación de rótulos y alérgenos línea pistacho" ${dis}></div>
      <div class="fila">
        <div class="campo"><label for="t-cat">Proceso</label><select id="t-cat" ${dis}>${optsCategorias(x.categoria)}</select></div>
        <div class="campo"><label for="t-puesto">Responsable</label>${puestoCampo}</div>
      </div>
      ${(() => {
        const otros = (S.data?.puestos || []).filter(p => p.activo !== false);
        const sel = partDe(x);
        if (!toca) return sel.length ? `<div class="campo"><label>También participan</label><div class="chips">${sel.map(id => `<span class="chip-ck">${esc(nombrePuesto(id))}</span>`).join('')}</div></div>` : '';
        return `<div class="campo"><label>También participan <span class="muted">(ven la tarea y van tildando el checklist; la cierra el responsable)</span></label>
          <div class="chips" id="t-part">${otros.map(p => `<label class="chip-ck" data-pid="${esc(p.id)}"><input type="checkbox" value="${esc(p.id)}" ${sel.includes(p.id) ? 'checked' : ''}>${esc(p.corto)}</label>`).join('')}</div></div>`;
      })()}
      <div class="fila">
        <div class="campo"><label for="t-urg">Urgencia</label><select id="t-urg" ${dis}>${optsUrg(x.urgencia)}</select></div>
        <div class="campo"><label for="t-vence">Vence</label><input type="date" id="t-vence" value="${esc(x.vence || hoy())}" ${dis}></div>
        <div class="campo"><label for="t-est">Estado</label><select id="t-est" ${dis}>${optsEstados(x.estado)}</select></div>
      </div>
      <div class="campo resuelta-c ${x.estado === 'resuelto' ? '' : 'hidden'}"><label for="t-horas">Tiempo real que llevó (horas)</label><input type="number" id="t-horas" step="0.25" min="0.25" max="200" value="${x.horas ?? ''}" placeholder="Ej. 1,5 = 1 h 30 min" ${dis}></div>
      <div class="campo"><label for="t-ck">Checklist (un punto por renglón)</label><textarea id="t-ck" rows="3" placeholder="Tomar muestra&#10;Cargar planilla&#10;Validar con la Líder" ${dis}>${esc((x.checklist || []).map(c => c.texto).join('\n'))}</textarea></div>
      <div class="campo"><label for="t-notas">Notas técnicas / observaciones</label><textarea id="t-notas" rows="2" placeholder="Lote, línea, normativa, bloqueos…" ${dis}>${esc(x.notas || '')}</textarea></div>
      ${x.cierre_nota ? `<div class="cierre-nota"><b>Comentario de cierre:</b> ${esc(x.cierre_nota)}</div>` : ''}
      ${nueva ? '' : `<p class="ayuda">Cargada ${fmtFH(x.creado_at)}${x.creado_por ? ' por ' + esc(persona(x.creado_por)) : ''}${x.resuelto_at ? ` · cerrada ${fmtFH(x.resuelto_at)}` : ''} · <button type="button" class="btn-link" id="t-hist">Ver movimientos</button></p><div id="t-hist-c"></div>`}
      <div class="acciones" style="justify-content:space-between;margin-top:16px">
        <span>${!nueva && toca && esAdmin() ? `<button type="button" class="btn btn-rojo" id="t-borrar">${ICO.trash}Borrar</button>` : ''}</span>
        <span class="acciones">${toca ? `<button type="button" class="btn" data-cerrar>Cancelar</button><button class="btn btn-acento" type="submit">${nueva ? 'Guardar y asignar' : 'Guardar'}</button>` : '<button type="button" class="btn" data-cerrar>Cerrar</button>'}</span>
      </div>
    </form>`, {
    ancho: false,
    alMontar: (el, cerrar) => {
      $$('[data-cerrar]', el).forEach(b => b.onclick = cerrar);
      const est = $('#t-est', el);
      est.onchange = () => $('.resuelta-c', el).classList.toggle('hidden', est.value !== 'resuelto');
      const pSel = $('select#t-puesto', el), hint = $('#t-carga', el);
      const pintarCarga = () => {
        if (!hint || !pSel || !esAdmin()) return;
        const st = stats(pSel.value);
        hint.className = 'ayuda ' + (st.saturado ? 'txt-neg' : st.limite ? 'txt-warn' : 'txt-pos');
        hint.textContent = st.saturado ? `Puesto saturado (${st.activas}/${st.max} activas)` : st.limite ? `Puesto al límite (${st.activas}/${st.max} activas)` : `Con lugar (${st.activas}/${st.max} activas)`;
      };
      // El responsable no aparece como participante
      const ocultarResp = () => { const r = $('#t-puesto', el)?.value; $$('#t-part [data-pid]', el).forEach(c => { const es = c.dataset.pid === r; c.hidden = es; if (es) $('input', c).checked = false; }); };
      if (pSel) { pSel.onchange = () => { pintarCarga(); ocultarResp(); }; pintarCarga(); }
      ocultarResp();
      if ($('#t-hist', el)) $('#t-hist', el).onclick = async (e) => {
        e.currentTarget.remove();
        const c = $('#t-hist-c', el);
        c.innerHTML = '<span class="cargando"></span>';
        try {
          const h = (await api(`/api/tareas/${x.id}/historial`)).historial || [];
          c.innerHTML = h.length ? `<ul class="movs">${h.map(m => `<li><span class="mono">${fmtFH(m.ts)}</span> <b>${esc(persona(m.quien))}</b> ${esc(m.accion)}${m.detalle ? ': ' + esc(m.detalle) : ''}</li>`).join('')}</ul>` : '<p class="muted small">Sin movimientos registrados.</p>';
        } catch (err) { c.innerHTML = `<p class="txt-neg small">${esc(err.message)}</p>`; }
      };
      if ($('#t-borrar', el)) $('#t-borrar', el).onclick = async () => {
        if (!(await confirmar(`Se borra "${x.titulo}" del tablero y del historial.`, { boton: 'Borrar', peligro: true }))) return modalTarea(x);
        try {
          await api('/api/tareas/' + x.id, { method: 'DELETE' });
          S.data.tareas = S.data.tareas.filter(y => y.id !== x.id); repintar(); toast('Tarea borrada');
        } catch (err) { toast(err.message, true); }
      };
      if (!toca) return;
      $('#f-tarea', el).onsubmit = (e) => {
        e.preventDefault();
        const datos = {
          titulo: $('#t-tit', el).value.trim(), categoria: $('#t-cat', el).value, puesto_id: $('#t-puesto', el).value,
          urgencia: $('#t-urg', el).value, vence: $('#t-vence', el).value, estado: est.value,
          checklist: $('#t-ck', el).value.split('\n').map(s => s.trim()).filter(Boolean),
          notas: $('#t-notas', el).value.trim(),
        };
        if ($('#t-part', el)) datos.participantes = $$('#t-part input:checked', el).map(i => i.value);
        if (est.value === 'resuelto') {
          datos.horas = Number(String($('#t-horas', el).value).replace(',', '.'));
          if (!(datos.horas > 0)) { toast('Indicá cuánto tiempo real llevó.', true); $('#t-horas', el).focus(); return; }
        }
        conBoton($('button[type=submit]', el), async () => {
          if (nueva) {
            const r = await api('/api/tareas', { method: 'POST', body: datos });
            r.tareas.forEach(aplicar); repintar(); cerrar();
            toast('Tarea cargada y priorizada');
          } else {
            await guardarTarea(x.id, datos); cerrar(); toast('Tarea actualizada');
          }
        });
      };
    },
  });
}

// ---------------------------------------------------------------------------
//  MODAL: cerrar tarea y registrar el tiempo real
// ---------------------------------------------------------------------------
function modalResolver(t) {
  if (!t || !puedeTocar(t)) return;
  const sugerido = t.iniciado_at ? horasCorriendo(t) : 0.5;
  modal(`<h2>Cerrar tarea y registrar tiempo</h2>
    <div class="cierre-cab"><small>Pendiente a cerrar</small><b>${esc(t.titulo)}</b>
      <span>${t.iniciado_at ? `Desde que se empezó pasaron ${fmtHoras(horasCorriendo(t))}.` : 'No tenía el reloj corriendo: indicá el tiempo real que le dedicaste.'}</span></div>
    <form id="f-res">
      <div class="campo"><label for="r-h">Tiempo real que llevó (horas) *</label>
        <div class="horas-in"><input type="number" id="r-h" step="0.25" min="0.25" max="200" required value="${sugerido}" inputmode="decimal"><span>horas</span></div>
        <div class="presets">${[[0.25, '15 min'], [0.5, '30 min'], [1, '1 h'], [2, '2 h'], [4, '4 h']].map(([v, l]) => `<button type="button" data-h="${v}">${l}</button>`).join('')}</div></div>
      <div class="campo"><label for="r-n">Comentario de cierre / acción tomada (opcional)</label><textarea id="r-n" rows="2" placeholder="Ej. Lote liberado tras verificación, desvío cerrado sin reincidencia…"></textarea></div>
      <div class="acciones" style="justify-content:flex-end"><button type="button" class="btn" data-cerrar>Cancelar</button><button class="btn btn-acento" type="submit">${ICO.check}Confirmar cierre</button></div>
    </form>`, {
    foco: false,
    alMontar: (el, cerrar) => {
      $('[data-cerrar]', el).onclick = cerrar;
      $$('[data-h]', el).forEach(b => b.onclick = () => { $('#r-h', el).value = b.dataset.h; });
      $('#f-res', el).onsubmit = (e) => {
        e.preventDefault();
        const horas = Number(String($('#r-h', el).value).replace(',', '.'));
        if (!(horas > 0)) return toast('Indicá el tiempo real.', true);
        conBoton($('button[type=submit]', el), async () => {
          const r = await guardarTarea(t.id, { estado: 'resuelto', horas, cierre_nota: $('#r-n', el).value.trim() });
          if (S.data.resueltas_hoy) { S.data.resueltas_hoy.n++; S.data.resueltas_hoy.horas += horas; }
          cerrar(); repintar(); toast(`Cerrada en ${fmtHoras(r.horas)} reales`);
        });
      };
    },
  });
}

// ---------------------------------------------------------------------------
//  MODAL: carga rápida (texto libre o grilla)
// ---------------------------------------------------------------------------
const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const sinTilde = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function proximoDia(nombre) {
  const objetivo = DIAS.indexOf(nombre);
  const hoyD = new Date(Date.now() - 3 * 3600e3).getUTCDay();
  let dif = (objetivo - hoyD + 7) % 7; if (dif === 0) dif = 7;
  return diaAR(dif);
}
// Palabras que eligen el puesto (las del tablero anterior + el nombre corto de cada puesto)
const CLAVES_PUESTO = [
  [/\b(insp2|inspectora\s*2|turno tarde|tt)\b/, 'insp2'], [/\b(insp1|inspectora\s*1|turno manana|tm)\b/, 'insp1'],
  [/\b(poes|lab|laboratorio|micro|hisopado)\b/, 'poes_lab'], [/\b(reg|regulatorios|rotulo|anmat|octogono|etiqueta)\b/, 'regulatorios'],
  [/\b(analista|kpi|indicador|instructivo)\b/, 'analista'], [/\b(lider|auditoria externa)\b/, 'lider'],
];
function leerLinea(linea) {
  const crudo = linea.trim(), l = sinTilde(crudo);
  let urgencia = 'media';
  if (/\b(critic[ao]|urgente|bloqueo|inmediat[ao])\b/.test(l)) urgencia = 'critica';
  else if (/\b(alta|prioritari[ao]|importante)\b/.test(l)) urgencia = 'alta';
  else if (/\b(baja|rutina|cuando pueda)\b/.test(l)) urgencia = 'baja';
  let puesto_id = '';
  const elegibles = puestosElegibles();
  for (const p of elegibles) if (p.corto && l.includes(sinTilde(p.corto))) { puesto_id = p.id; break; }
  if (!puesto_id) for (const [re, id] of CLAVES_PUESTO) if (re.test(l) && elegibles.some(p => p.id === id)) { puesto_id = id; break; }
  if (!puesto_id) puesto_id = S.hoyPuesto && elegibles.some(p => p.id === S.hoyPuesto) ? S.hoyPuesto : (S.mios[0] || elegibles[0]?.id || '');
  let categoria = 'Auditoría BPM';
  if (/\b(desvio|no conformidad|bloqueo|retenid)/.test(l)) categoria = 'No Conformidad / Desvíos';
  else if (/\b(lab|micro|hisopado|atp|listeria|placa|muestra)/.test(l)) categoria = 'Laboratorio / Microbiología';
  else if (/\b(poes|limpieza|cip|sanitiz|saneamiento)/.test(l)) categoria = 'Verificación POES';
  else if (/\b(rotulo|etiqueta|anmat|octogono|ficha tecnica|tabla nutricional|regulator)/.test(l)) categoria = 'Asuntos Regulatorios / Rótulos';
  else if (/\b(kpi|indicador|instructivo|informe|resumen|planilla|documento)/.test(l)) categoria = 'Documentación / KPIs';
  let vence = hoy();
  if (/\bpasado manana\b/.test(l)) vence = diaAR(2);
  else if (/\bmanana\b/.test(l) && !/\bturno manana\b/.test(l)) vence = diaAR(1);
  else { const d = l.match(/\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/); if (d) vence = proximoDia(d[1]); }
  let titulo = crudo
    .replace(/\b(insp1|insp2|poes|lab|regulatorios|reg|analista|l[ií]der|urgente|cr[ií]tic[ao]|alta|media|baja|hoy|pasado mañana|mañana|para el (lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\b/gi, '')
    .replace(/\s{2,}/g, ' ').replace(/[\s,.;-]+$/, '').trim();
  if (!titulo) titulo = crudo;
  titulo = titulo.charAt(0).toUpperCase() + titulo.slice(1);
  return { titulo, categoria, puesto_id, urgencia, vence };
}

function modalCargaRapida() {
  if (!puedeCargar()) return;
  let borrador = [];
  const filaEditable = (x, i) => `<tr>
    <td><input data-k="titulo" data-i="${i}" value="${esc(x.titulo)}" maxlength="200" placeholder="Ej. Controlar temperatura cámara 3"></td>
    <td><select data-k="categoria" data-i="${i}">${optsCategorias(x.categoria)}</select></td>
    <td><select data-k="puesto_id" data-i="${i}">${optsPuestos(x.puesto_id)}</select></td>
    <td><select data-k="urgencia" data-i="${i}">${Object.entries(URG).map(([k, v]) => `<option value="${k}" ${k === x.urgencia ? 'selected' : ''}>${v.t}</option>`).join('')}</select></td>
    <td><input type="date" data-k="vence" data-i="${i}" value="${esc(x.vence)}"></td>
    <td><button type="button" class="ibtn chico" data-quitar="${i}" title="Quitar" aria-label="Quitar">${ICO.x}</button></td></tr>`;
  modal(`<h2>Carga rápida del día</h2>
    <p class="muted" style="margin:-6px 0 12px">Cargá pendientes al instante, sin estimar tiempos: el tiempo real se anota al cerrarlos.</p>
    <div class="tabs cr-tabs"><button class="activo" data-tab="texto">Texto libre / dictado</button><button data-tab="grilla">Fila por fila</button></div>
    <div data-panel="texto" class="cr-panel">
      <p class="ayuda">Una tarea por renglón (sirve pegar notas de WhatsApp o dictar). Se detecta automáticamente la <b>urgencia</b> (crítica, urgente, alta, baja), la <b>fecha</b> (hoy, mañana, viernes…), el <b>proceso</b>${esAdmin() ? ' y el <b>responsable</b> (insp1, insp2, poes, lab, analista, reg, líder o el nombre corto del puesto)' : ''}. <button type="button" class="btn-link" id="cr-ej">Ver un ejemplo</button></p>
      <textarea id="cr-txt" rows="5" class="mono-suave" placeholder="Auditar línea de bombones y temple de chocolate hoy urgente insp1&#10;Validar ficha técnica pistachos para el viernes regulatorios&#10;Controlar ATP tanque pasteurizador mañana poes"></textarea>
      <div class="acciones" style="justify-content:flex-end;margin-top:10px"><button type="button" class="btn btn-negro" id="cr-leer">${ICO.search}Procesar y revisar</button></div>
    </div>
    <div data-panel="grilla" class="cr-panel hidden"><p class="ayuda">Completá las filas que necesites (con Tab pasás al campo siguiente). Las filas sin título no se cargan.</p></div>
    <div id="cr-prev" class="hidden">
      <div class="tabla-wrap cr-tabla"><table><thead><tr><th>Tarea</th><th>Proceso</th><th>Responsable</th><th>Urgencia</th><th>Vence</th><th></th></tr></thead><tbody id="cr-body"></tbody></table></div>
      <div class="acciones" style="justify-content:space-between;margin-top:12px"><button type="button" class="btn btn-chico" id="cr-mas">${ICO.mas}Otra fila</button>
        <span class="acciones"><button type="button" class="btn" data-cerrar>Cancelar</button><button type="button" class="btn btn-acento" id="cr-ok">${ICO.check}Cargar al tablero</button></span></div>
    </div>`, {
    ancho: true,
    alMontar: (el, cerrar) => {
      const pintarPrev = () => {
        $('#cr-prev', el).classList.toggle('hidden', !borrador.length);
        $('#cr-body', el).innerHTML = borrador.map(filaEditable).join('');
        $$('[data-k]', el).forEach(inp => inp.oninput = inp.onchange = () => { borrador[Number(inp.dataset.i)][inp.dataset.k] = inp.value; });
        $$('[data-quitar]', el).forEach(b => b.onclick = () => { borrador.splice(Number(b.dataset.quitar), 1); pintarPrev(); });
        const ok = $('#cr-ok', el); if (ok) ok.innerHTML = `${ICO.check}Cargar ${borrador.filter(x => x.titulo.trim()).length || ''} al tablero`;
      };
      const filaVacia = () => ({ titulo: '', categoria: CATEGORIAS[0], puesto_id: S.hoyPuesto && puestosElegibles().some(p => p.id === S.hoyPuesto) ? S.hoyPuesto : (S.mios[0] || puestosElegibles()[0]?.id), urgencia: 'media', vence: hoy() });
      $$('[data-tab]', el).forEach(b => b.onclick = () => {
        $$('[data-tab]', el).forEach(x => x.classList.toggle('activo', x === b));
        $$('[data-panel]', el).forEach(p => p.classList.toggle('hidden', p.dataset.panel !== b.dataset.tab));
        if (b.dataset.tab === 'grilla' && !borrador.length) { borrador = [filaVacia(), filaVacia(), filaVacia(), filaVacia()]; pintarPrev(); }
      });
      $('#cr-ej', el).onclick = () => {
        $('#cr-txt', el).value = 'Auditar temple de chocolate y alérgenos en línea bombones hoy urgente insp1\nVerificar peso neto y sellado en línea paletas hoy alta insp2\nHisopado ATP en tanque pasteurizador mañana crítica poes\nRevisar tabla nutricional y octógonos nuevo sabor dulce de leche viernes regulatorios';
      };
      $('#cr-leer', el).onclick = () => {
        const lineas = $('#cr-txt', el).value.split('\n').map(s => s.trim()).filter(Boolean);
        if (!lineas.length) return toast('Escribí al menos un renglón', true);
        borrador = [...borrador.filter(x => x.titulo.trim()), ...lineas.map(leerLinea)];
        pintarPrev();
        toast(`${lineas.length} ${lineas.length === 1 ? 'tarea detectada' : 'tareas detectadas'}: revisalas y confirmá`);
      };
      $('#cr-mas', el).onclick = () => { borrador.push(filaVacia()); pintarPrev(); $$('[data-k="titulo"]', el).pop()?.focus(); };
      $('[data-cerrar]', el).onclick = cerrar;
      $('#cr-ok', el).onclick = (e) => {
        const tareas = borrador.filter(x => x.titulo.trim());
        if (!tareas.length) return toast('Completá al menos el título de una fila', true);
        conBoton(e.currentTarget, async () => {
          const r = await api('/api/tareas', { method: 'POST', body: { tareas } });
          r.tareas.forEach(aplicar); repintar(); cerrar();
          toast(`${r.tareas.length} pendientes cargados y ordenados por prioridad`);
        });
      };
    },
  });
}

// ---------------------------------------------------------------------------
//  MODAL: rebalanceo (sugerencias de derivación para los puestos saturados)
// ---------------------------------------------------------------------------
function modalRebalanceo() {
  if (!esAdmin() || S.ro) return;
  const pintar = (el) => {
    const ps = S.data.puestos || [];
    const saturados = ps.filter(p => stats(p.id).saturado);
    const libres = ps.filter(p => { const s = stats(p.id); return !s.saturado && !s.limite; });
    el.innerHTML = `<h2>Cuellos de botella y rebalanceo</h2>
      <p class="muted" style="margin:-6px 0 14px">Se mira la cantidad de pendientes activos de cada puesto contra su máximo, las urgencias críticas y qué procesos domina cada uno.</p>
      ${!saturados.length ? `<div class="ok-caja">${ICO.check}<div><b>No hay puestos saturados.</b><br><span class="muted">Todos trabajan dentro de su máximo de pendientes simultáneos.</span></div></div>` :
      saturados.map(p => {
        const st = stats(p.id);
        const movibles = porPrioridad(S.data.tareas.filter(t => t.puesto_id === p.id && t.estado === 'pendiente')).slice(0, 3);
        return `<div class="reb">
          <div class="reb-cab">${avatarPuesto(p)}<div><b>${esc(p.nombre)}</b><span class="txt-neg small">${st.activas} activas (máximo ${st.max}) · ${st.criticas} críticas</span></div></div>
          ${movibles.length ? movibles.map(t => {
            const cand = libres.find(c => (c.habilidades || []).includes(t.categoria)) || libres[0];
            return `<div class="reb-t"><div><b>${esc(t.titulo)}</b><small>${cand ? `Sugerencia: derivar a <b>${esc(cand.corto)}</b> (${stats(cand.id).activas}/${cand.max_activas} activas)` : 'Todo el equipo está al límite'}</small></div>
              ${cand ? `<button class="btn btn-chico btn-negro" data-mover="${t.id}" data-a="${esc(cand.id)}">Derivar</button>` : ''}</div>`;
          }).join('') : '<p class="muted small">Todas sus tareas ya están en curso: conviene asignar los nuevos ingresos del día a otro puesto.</p>'}
        </div>`;
      }).join('')}
      <div class="acciones" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-cerrar>Cerrar</button></div>`;
    $$('[data-mover]', el).forEach(b => b.onclick = () => conBoton(b, async () => {
      const p = puesto(b.dataset.a);
      await guardarTarea(b.dataset.mover, { puesto_id: b.dataset.a }, { msg: `Derivada a ${p ? p.corto : 'otro puesto'}` });
      pintar(el);
    }));
  };
  modal('<div></div>', { ancho: true, foco: false, alMontar: (el, cerrar) => { pintar(el); el.addEventListener('click', (e) => { if (e.target.closest('[data-cerrar]')) cerrar(); }); } });
}

// ---------------------------------------------------------------------------
//  Exportar (CSV que abre directo en Excel)
// ---------------------------------------------------------------------------
// Un texto que empieza con = + - @ Excel lo toma como fórmula: se le antepone un apóstrofo. Los números quedan igual
const celdaCsv = (v) => { const s = String(v ?? ''); return `"${(/^([=+@\t\r]|-.)/.test(s) && !/^[+-]?[\d.,]+ ?%?$/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; };
function exportarCSV(lista, nombre) {
  if (!lista.length) return toast('No hay tareas para bajar', true);
  const c = celdaCsv;
  const filas = [['N°', 'Tarea', 'Proceso', 'Puesto', 'Urgencia', 'Estado', 'Vence', 'Cargada', 'Cerrada', 'Horas reales', 'Checklist', 'Notas', 'Comentario de cierre'].map(c).join(';')];
  lista.forEach(t => {
    const ck = t.checklist || [];
    filas.push([t.id, t.titulo, t.categoria, nombrePuesto(t.puesto_id), URG[t.urgencia]?.t || t.urgencia, nombreEstado(t.estado), fmtLarga(t.vence),
      fmtFH(t.creado_at), t.resuelto_at ? fmtFH(t.resuelto_at) : '', t.horas != null ? String(t.horas).replace('.', ',') : '',
      ck.length ? `${ck.filter(x => x.hecho).length}/${ck.length}` : '', t.notas || '', t.cierre_nota || ''].map(c).join(';'));
  });
  const blob = new Blob(['\uFEFF' + filas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `calidad_${nombre}_${hoy()}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Archivo descargado');
}

// ---------------------------------------------------------------------------
//  Service worker (app instalable)
// ---------------------------------------------------------------------------
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => null));

/* Marco común de Herramientas: botón negro "‹ Herramientas" arriba de la barra lateral y la ruta
   "Herramientas / Calidad / …" en la barra de arriba. No aparece para quien usa una sola app (operativos). */
(function marcoHerramientas() {
  try { if (localStorage.getItem('herr_portal') === '0') return; } catch (e) { /* sin storage */ }
  document.head.insertAdjacentHTML('beforeend', `<style id="herr-marco">
    .herr-volver { display: flex !important; align-items: center; gap: 9px; margin: 0 0 14px; padding: 10px 12px !important; border-radius: 12px !important; background: #15140f !important; color: #fff !important; text-decoration: none !important; font: 600 14px/1.1 'Instrument Sans', system-ui, sans-serif !important; box-shadow: none !important; }
    .herr-volver:hover { background: #2c2a22 !important; }
    .herr-volver svg { width: 16px !important; height: 16px !important; flex: none; color: #fff !important; }
    .herr-volver b { flex: 1; font-weight: 600; }
    .herr-ruta { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; }
    .herr-ruta a { color: inherit; opacity: .6; text-decoration: none; }
    .herr-ruta a:hover { opacity: 1; text-decoration: underline; }
    .herr-ruta i { font-style: normal; opacity: .45; }
  </style>`);
  const FLECHA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>';
  const GRILLA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';
  const poner = () => {
    document.querySelectorAll('aside.side').forEach(s => {
      if (s.querySelector('.herr-volver')) return;
      const br = s.querySelector(':scope > .brand');
      (br || s).insertAdjacentHTML(br ? 'afterend' : 'afterbegin', `<a class="herr-volver" href="https://herramientas.luccianos.com.ar" title="Volver a Herramientas">${FLECHA}<b>Herramientas</b>${GRILLA}</a>`);
    });
    document.querySelectorAll('header.top .crumbs').forEach(c => {
      if (!c.querySelector('.herr-ruta')) c.insertAdjacentHTML('afterbegin', `<span class="herr-ruta"><a href="https://herramientas.luccianos.com.ar">Herramientas</a><i>/</i><span>Calidad</span><i>/</i></span> `);
    });
  };
  new MutationObserver(poner).observe(document.documentElement, { childList: true, subtree: true });
  poner();
})();

/* ---- Aviso de versión nueva (igual en todas las herramientas): si mientras la app está abierta se publica una
   versión nueva, aparece abajo "Hay una versión nueva" con el botón Actualizar. Se revisa cada 3 minutos y al volver a la pestaña (pidiendo index.html con una marca, para saltear la copia guardada de GitHub Pages). ---- */
(function avisoVersionNueva() {
  const APP = 'Calidad', MODO = 'v', BUILD = '';   // BUILD = nombre de la versión de esta copia (el mismo que CACHE en sw.js)
  let mostrado = false, base = null;
  // 2026-12-17: se saca la marca "act" de la dirección después de actualizar (queda prolija)
  try { const u = new URL(location.href); if (u.searchParams.has('act')) { u.searchParams.delete('act'); history.replaceState(history.state, '', u.pathname + u.search + u.hash); } } catch (e) { /* nada */ }
  async function hayNueva() {
    if (MODO === 'v') {
      const s = document.querySelector('script[src*="app.js"]');
      const actual = s && (s.getAttribute('src').match(/[?&]v=([^&]+)/) || [])[1];
      if (!actual) return false;
      const html = await (await fetch('index.html?_v=' + Date.now(), { cache: 'no-store' })).text();
      const nueva = (html.match(/app\.js\?v=([^"'&]+)/) || [])[1];
      return !!nueva && nueva !== actual;
    }
    if (MODO === 'sw') {
      const txt = await (await fetch('sw.js?_v=' + Date.now(), { cache: 'no-store' })).text();
      const nombre = (txt.match(/CACHE\s*=\s*["']([^"']+)["']/) || [])[1];
      // si ya se intentó actualizar a esa versión en esta pestaña, no se insiste (evita avisos repetidos)
      let ya = null; try { ya = sessionStorage.getItem('herr_v_intento'); } catch (e) { /* sin storage */ }
      return !!nombre && nombre !== BUILD && nombre !== ya;
    }
    const html = await (await fetch(location.pathname + '?_v=' + Date.now(), { cache: 'no-store' })).text();
    if (base === null) { base = html; return false; }
    return html !== base;
  }
  async function actualizar(b) {
    b.disabled = true; b.textContent = 'Actualizando…';
    if (MODO === 'sw') { try { const t = await (await fetch('sw.js?_v=' + Date.now(), { cache: 'no-store' })).text(); sessionStorage.setItem('herr_v_intento', (t.match(/CACHE\s*=\s*["']([^"']+)["']/) || [])[1] || ''); } catch (e) { /* nada */ } }
    try {
      if (navigator.serviceWorker) for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      if ('caches' in window) for (const k of await caches.keys()) await caches.delete(k);
    } catch (e) { /* igual se recarga */ }
    // 2026-12-17: se recarga con una marca en la dirección para que GitHub Pages no devuelva la copia vieja que guarda hasta 10 min
    try { const u = new URL(location.href); u.searchParams.set('act', Date.now()); location.replace(u.toString()); } catch (e) { location.reload(); }
  }
  function mostrar() {
    if (mostrado) return; mostrado = true;
    document.head.insertAdjacentHTML('beforeend', `<style id="herr-version">
      .herr-version { position: fixed; left: 50%; bottom: calc(18px + env(safe-area-inset-bottom, 0px)); transform: translateX(-50%); z-index: 9999;
        display: flex; align-items: center; gap: 14px; padding: 10px 10px 10px 18px; border-radius: 999px; background: #15140f; color: #fff;
        font: 500 14px/1.2 'Instrument Sans', system-ui, sans-serif; box-shadow: 0 14px 34px rgba(21,20,15,.25); animation: herr-v-in .35s cubic-bezier(.16,1,.3,1); max-width: calc(100vw - 24px); }
      .herr-version b { font-weight: 600; }
      .herr-version button { border: 0; border-radius: 999px; padding: 9px 16px; background: #A8C686; color: #1d2f0d; font: 700 13.5px 'Instrument Sans', system-ui, sans-serif; cursor: pointer; white-space: nowrap; }
      .herr-version button:hover { background: #b9d59a; }
      @keyframes herr-v-in { from { opacity: 0; transform: translate(-50%, 12px); } }
      @media (max-width: 860px) { .herr-version { bottom: calc(86px + env(safe-area-inset-bottom, 0px)); } }
    </style>`);
    const d = document.createElement('div');
    d.className = 'herr-version'; d.setAttribute('role', 'status');
    d.innerHTML = `<span><b>Hay una versión nueva</b> de ${APP}</span><button type="button">Actualizar</button>`;
    d.querySelector('button').onclick = (e) => actualizar(e.currentTarget);
    document.body.appendChild(d);
  }
  // El botón de actualizar de arriba también trae la versión nueva si la hay (nadie tiene que saber Ctrl+F5)
  document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('#b-actualizar, #v-refrescar');
    if (b) hayNueva().then(n => { if (n) actualizar(document.createElement('button')); }).catch(() => null);
  }, true);
  const revisar = () => { if (!mostrado && navigator.onLine !== false) hayNueva().then(n => { if (n) mostrar(); }).catch(() => null); };
  setTimeout(revisar, 4000);
  setInterval(revisar, 3 * 60e3);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') revisar(); });
})();

// ---------------------------------------------------------------------------
//  Guía de uso y Mi cuenta (igual que en el resto de las Herramientas)
// ---------------------------------------------------------------------------
async function vistaGuia(el) {
  el.innerHTML = `<div class="encabezado"><div><h1>Guía de uso</h1><p>Cómo se cargan, se priorizan y se cierran las tareas de Calidad.</p></div></div>
    <div class="dos"><div class="panel panel-pad guia-txt">
      <h2 style="margin-bottom:10px">El día a día</h2>
      <p><b>1. Mi día.</b> Es la hoja de ruta de tu puesto, en el orden en que conviene hacerla. Cada tilde se ve al instante en el tablero.</p>
      <p><b>2. Cargar pendientes.</b> “Carga rápida”: una tarea por renglón (sirve pegar notas de WhatsApp o dictar), sin estimar tiempos. “Tarea detallada” si hace falta más información (lote, línea, prioridad).</p>
      <p><b>3. Avanzar.</b> Cada tarea pasa por Pendiente → En ejecución → En revisión → Resuelto. Al cerrarla se anota el tiempo real que llevó.</p>
      <p><b>4. Compartir.</b> Desde tu puesto podés copiar el listado y pegarlo en WhatsApp.</p>
      <p><b>Tareas compartidas.</b> Una tarea puede tener, además del responsable, otros puestos que <b>también participan</b> (se eligen al editarla). A todos les aparece en su tablero y en “Mi día”; cada uno va tildando lo que hace y al lado queda su nombre. La edita, deriva y cierra el responsable o la Líder.</p>
    </div><div class="panel panel-pad guia-txt">
      <h2 style="margin-bottom:10px">Tablero (Líder de Calidad)</h2>
      <p><b>Semáforo:</b> compara los pendientes activos de cada puesto contra su máximo (se configura en “Equipo y puestos”). Las urgencias críticas se marcan aparte.</p>
      <p><b>Rebalancear:</b> cuando un puesto está saturado, la app propone repartir tareas a otro puesto.</p>
      <p><b>Historial:</b> tareas cerradas con el tiempo real de cada una, para ver cuánto llevan los procesos.</p>
      <p><b>Para que alguien vea su puesto:</b> en “Equipo y puestos” se pone su mail (el mismo con el que entra a Herramientas) y además tiene que tener acceso a Calidad en el portal.</p>
    </div></div>
    <div class="dos" style="margin-top:16px"><div class="panel panel-pad guia-txt">
      <h2 style="margin-bottom:10px">Auditorías y No Conformidades</h2>
      <p><b>Realizada:</b> se cargan las No Conformidades que dejó el auditor, cada una con el área que la resuelve y la foto del <em>antes</em>.</p>
      <p><b>Futura:</b> se listan los requerimientos a tener listos antes de que venga la auditoría.</p>
      <p><b>Seguimiento:</b> cada avance (lo que informa el área, con la foto del <em>después</em>) lo carga Calidad y la deja “Lista para verificar”. El <b>cierre oficial lo da la Líder</b>, comparando el antes y el después.</p>
    </div><div class="panel panel-pad guia-txt">
      <h2 style="margin-bottom:10px">Control de retenciones</h2>
      <p><b>Retener:</b> producto y lote, tipo, motivo y quién retiene. La acción inmediata queda como pendiente.</p>
      <p><b>Seguimiento:</b> cada área suma sus acciones o resultados (laboratorio, producción, depósito) y se van tildando.</p>
      <p><b>Liberar o rechazar</b> el lote lo hace <b>la Líder</b>. Con “Avisar por WhatsApp” se arma el mensaje con todo el detalle para enviarlo al grupo.</p>
    </div></div>
    <div class="panel panel-pad guia-txt" style="margin-top:16px"><p><b>Buscar:</b> <kbd>Ctrl</kbd> <kbd>K</kbd> desde cualquier pantalla (tarea, lote o línea). <b>¿Dudas?</b> Escribile a la Líder de Calidad.</p></div>`;
}
async function vistaMiCuenta(el) {
  const u = S.user || {};
  el.innerHTML = `<div class="encabezado"><div><h1>Mi cuenta</h1><p>${esc(persona(u.email) || u.nombre || '')} · ${esc(u.email || '')}${S.mios && S.mios.length ? ' · ' + esc(S.mios.map(nombrePuesto).join(', ')) : ''}</p></div></div>
    <div class="panel panel-pad" style="max-width:560px"><h2 style="margin-bottom:12px">Usuario y contraseña</h2>
      <p class="muted">Usás el mismo usuario en todas las herramientas de Lucciano's. La contraseña y los permisos se manejan desde el portal.</p>
      <a class="btn btn-negro" href="${PORTAL}" style="text-decoration:none">Ir al portal</a></div>`;
}

// ===========================================================================
//  1.3 — AUDITORÍAS Y NO CONFORMIDADES  +  CONTROL DE RETENCIONES
//  (antes en Google Sites). Lo carga el equipo de Calidad; cerrar una NC y liberar o rechazar un lote: solo la Líder.
// ===========================================================================
ICO.auditoria = svgI('<path d="M9 3h6l1 2h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h3z"/><path d="M9 13l2 2 4-4"/>');
ICO.escudo = svgI('<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="M12 8v5M12 16h.01"/>');
ICO.camara = svgI('<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/>');
ICO.wa = svgI('<path d="M3 21l1.7-5A8.5 8.5 0 1 1 8 19.3z"/><path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1-1.5-2-1-1 .8a4 4 0 0 1-2-2l.8-1-1-2z"/>');
ICO.volver = svgI('<path d="M19 12H5M11 18l-6-6 6-6"/>');

const NC_EST = {
  abierta: { t: 'Abierta', c: 'b-critica' },
  derivada: { t: 'Derivada / en ejecución', c: 'b-warn' },
  verificacion: { t: 'Lista para verificar', c: 'b-recibida' },
  cerrada: { t: 'Cerrada por Calidad', c: 'b-ok' },
};
const RET_EST = {
  retenido: { t: 'Retenido', c: 'b-critica', e: '🔴' },
  analisis: { t: 'En análisis', c: 'b-recibida', e: '🔬' },
  correctiva: { t: 'En acción correctiva', c: 'b-warn', e: '🛠️' },
  liberado: { t: 'Liberado', c: 'b-ok', e: '🟢' },
  rechazado: { t: 'Rechazado / decomiso', c: 'b-cargada', e: '⛔' },
};
const badgeNC = (e) => `<span class="badge ${NC_EST[e]?.c || ''}">${esc(NC_EST[e]?.t || e)}</span>`;
const badgeRet = (e) => `<span class="badge ${RET_EST[e]?.c || ''}">${esc(RET_EST[e]?.t || e)}</span>`;
const tipoAud = (t) => t === 'futura' ? '<span class="tag tag-fut">Futura · requerimientos</span>' : '<span class="tag tag-real">Realizada · NC</span>';
const puedeRegistrar = () => !S.ro;
const segRegistros = (a) => `<div class="seg seg-reg" role="tablist">
  <a href="#/auditorias" class="${a === 'aud' ? 'on' : ''}" role="tab" aria-selected="${a === 'aud'}">${ICO.auditoria}Auditorías y NC</a>
  <a href="#/retenciones" class="${a === 'ret' ? 'on' : ''}" role="tab" aria-selected="${a === 'ret'}">${ICO.escudo}Retenciones</a></div>`;
const R = { aud: { tipo: '', entidad: '', q: '' }, ret: { tipo: '', estado: 'activos', q: '' } };
const sinTildeR = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// ---- Fotos: se achican en el celu (máx. 1280 px, JPEG) y se suben aparte; se muestran pidiéndolas con la sesión ----
async function achicarFoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, mal) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => mal(new Error('No se pudo leer la foto.')); i.src = url; });
    const max = 1280, k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.72);
  } finally { URL.revokeObjectURL(url); }
}
async function subirFoto(file) { return (await api('/api/fotos', { method: 'POST', body: { data: await achicarFoto(file) } })).id; }
const cacheFotos = new Map();
async function urlFoto(id) {
  if (!id) return null;
  if (cacheFotos.has(id)) return cacheFotos.get(id);
  const p = fetch(API + '/api/fotos/' + id, { headers: { Authorization: 'Bearer ' + S.token } }).then(r => r.ok ? r.blob() : null).then(b => b ? URL.createObjectURL(b) : null).catch(() => null);
  cacheFotos.set(id, p);
  return p;
}
// <img data-foto="id"> → la carga sola
function cargarFotos(root) {
  $$('img[data-foto]', root).forEach(async (im) => { const u = await urlFoto(Number(im.dataset.foto)); if (u) { im.src = u; im.closest('.foto')?.classList.add('lista'); } });
  $$('[data-ampliar]', root).forEach(b => b.onclick = async (e) => { e.stopPropagation(); const u = await urlFoto(Number(b.dataset.ampliar)); if (u) window.open(u, '_blank'); });
}
const fotoHTML = (id, et) => id ? `<figure class="foto" data-ampliar="${id}"><img data-foto="${id}" alt="${esc(et)}"><figcaption>${esc(et)}</figcaption></figure>`
  : `<figure class="foto sin"><div>${ICO.camara}<span>Sin foto</span></div><figcaption>${esc(et)}</figcaption></figure>`;
// Campo de foto en un formulario: devuelve una función que sube la foto elegida (o null)
function campoFoto(root, sel) {
  const inp = $(sel, root), prev = $(sel + '-prev', root);
  inp.onchange = () => {
    const f = inp.files?.[0];
    if (!f) { prev.innerHTML = ''; return; }
    const u = URL.createObjectURL(f);
    prev.innerHTML = `<img src="${u}" alt="Foto elegida"><button type="button" class="btn-link small" data-quitar>Quitar</button>`;
    $('[data-quitar]', prev).onclick = () => { inp.value = ''; prev.innerHTML = ''; };
  };
  return async () => (inp.files?.[0] ? subirFoto(inp.files[0]) : null);
}
// 1.8.0: varias fotos en un campo (hasta 8): muestra las que ya estaban y las nuevas, cada una con su "Quitar".
// Devuelve una función que sube las nuevas (en paralelo) y entrega la lista final de números de foto.
const MAX_FOTOS = 8;
function campoFotos(root, sel, iniciales = []) {
  const inp = $(sel, root), prev = $(sel + '-prev', root);
  let items = (iniciales || []).filter(Boolean).map(id => ({ id }));
  const pintar = () => {
    prev.innerHTML = items.map((x, i) => `<figure class="fp-item">${x.id ? `<img data-foto="${x.id}" alt="Foto ${i + 1}">` : `<img src="${x.url}" alt="Foto ${i + 1}">`}<button type="button" class="fp-quitar" data-q="${i}" aria-label="Quitar foto" title="Quitar">${ICO.x || '×'}</button></figure>`).join('');
    $$('[data-q]', prev).forEach(b => b.onclick = () => { const x = items[Number(b.dataset.q)]; if (x?.url) URL.revokeObjectURL(x.url); items.splice(Number(b.dataset.q), 1); pintar(); });
    $$('img[data-foto]', prev).forEach(async (im) => { const u = await urlFoto(Number(im.dataset.foto)); if (u) im.src = u; });
  };
  inp.onchange = () => {
    const nuevas = [...(inp.files || [])];
    const lugar = MAX_FOTOS - items.length;
    if (nuevas.length > lugar) toast(`Se pueden cargar hasta ${MAX_FOTOS} fotos.`);
    nuevas.slice(0, Math.max(0, lugar)).forEach(f => items.push({ file: f, url: URL.createObjectURL(f) }));
    inp.value = '';
    pintar();
  };
  pintar();
  return async () => (await Promise.all(items.map(x => x.id ? x.id : subirFoto(x.file)))).filter(Boolean);
}
const inputFotos = (id, txtBtn) => `<label class="btn btn-foto" for="${id}">${ICO.camara}${esc(txtBtn)}</label><input type="file" id="${id}" accept="image/*" multiple hidden><div class="fotos-prev" id="${id}-prev"></div>`;
// Galería de una columna (Antes / Después): la primera grande y el resto en una tira abajo
const galeria = (ids, et) => {
  const l = (ids || []).filter(Boolean);
  if (l.length < 2) return fotoHTML(l[0] || null, et);
  return `<div class="gal">${fotoHTML(l[0], `${et} · ${l.length} fotos`)}<div class="gal-mas">${l.slice(1).map((id, i) => `<figure class="foto chica" data-ampliar="${id}"><img data-foto="${id}" alt="${esc(et)} ${i + 2}"></figure>`).join('')}</div></div>`;
};
const inputFoto = (id, txtBtn) => `<label class="btn btn-foto" for="${id}">${ICO.camara}${esc(txtBtn)}</label><input type="file" id="${id}" accept="image/*" hidden><div class="foto-prev" id="${id}-prev"></div>`;

// ---------------------------------------------------------------------------
//  AUDITORÍAS Y NO CONFORMIDADES
// ---------------------------------------------------------------------------
async function vistaAuditorias(el) {
  const d = await api('/api/auditorias');
  let guia = true; try { guia = localStorage.getItem('calidad_guia_aud') !== '0'; } catch { }
  const m = d.metricas;
  el.innerHTML = `
    <div class="encabezado"><div><h1>Auditorías y No Conformidades</h1><p>Hallazgos de cada auditoría, a qué área se derivan y la evidencia del antes y el después hasta que Calidad los cierra.</p></div>
      <div class="acciones">${puedeRegistrar() ? `<button class="btn btn-acento" id="b-naud">${ICO.mas}Nueva auditoría</button>` : ''}</div></div>
    ${soloAud() ? '' : segRegistros('aud')}
    <section class="panel panel-pad guia-flujo ${guia && !soloAud() ? '' : 'hidden'}" id="guia-aud">
      <div class="gf-cab"><b>Cómo funciona</b><button class="btn-link small" id="b-guia-ocultar">Ocultar</button></div>
      <ol class="gf-pasos">
        <li><b>Cargá la auditoría y sus hallazgos.</b> <em>Realizada</em>: las No Conformidades que dejó el auditor. <em>Futura</em>: lo que hay que tener listo antes de que venga. Sumá la foto del <em>antes</em>.</li>
        <li><b>Derivación al área.</b> Mantenimiento, Producción, Depósito… hacen la corrección; Calidad carga los avances y la foto del <em>después</em>.</li>
        <li><b>Verificación y cierre.</b> La Líder compara el antes y el después y da el <em>cierre oficial</em>.</li>
      </ol></section>
    <div class="kpis kpis5">
      <div class="kpi"><div class="et">Auditorías</div><div class="val">${m.auditorias}</div><div class="sub">registradas</div></div>
      <div class="kpi ${m.nc_abiertas ? 'alerta' : ''}"><div class="et">NC abiertas / en proceso</div><div class="val">${m.nc_abiertas}</div><div class="sub">de auditorías realizadas</div></div>
      <div class="kpi"><div class="et">Requerimientos pendientes</div><div class="val">${m.req_pendientes}</div><div class="sub">para auditorías futuras</div></div>
      <div class="kpi"><div class="et">Para verificar</div><div class="val ${m.para_verificar ? 'txt-info' : ''}">${m.para_verificar}</div><div class="sub">esperan el cierre de la Líder</div></div>
      <div class="kpi ok"><div class="et">Cerradas por Calidad</div><div class="val">${m.cerradas}</div><div class="sub">verificadas</div></div>
    </div>
    <section class="panel">
      <div class="filtros">
        <div class="campo ancho"><label for="a-q">Buscar</label><div class="campo-buscar">${ICO.search}<input id="a-q" placeholder="Auditoría, entidad…" value="${esc(R.aud.q)}"></div></div>
        <div class="campo"><label for="a-tipo">Tipo</label><select id="a-tipo"><option value="">Todas</option><option value="realizada" ${R.aud.tipo === 'realizada' ? 'selected' : ''}>Realizadas (NC)</option><option value="futura" ${R.aud.tipo === 'futura' ? 'selected' : ''}>Futuras (requerimientos)</option></select></div>
        <div class="campo"><label for="a-ent">Entidad</label><select id="a-ent"><option value="">Todas las entidades</option>${d.entidades.map(e => `<option ${e === R.aud.entidad ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select></div>
      </div>
      <div id="a-lista" class="reg-grid"></div>
    </section>`;
  const pintar = () => {
    const q = sinTildeR(R.aud.q);
    const lista = d.auditorias.filter(a => (!R.aud.tipo || a.tipo === R.aud.tipo) && (!R.aud.entidad || a.entidad === R.aud.entidad) && (!q || sinTildeR(a.nombre + ' ' + a.entidad + ' ' + a.codigo).includes(q)));
    $('#a-lista').innerHTML = lista.length ? lista.map(a => {
      const hechos = a.total - a.abiertos;
      return `<a class="reg-card" href="#/auditoria/${a.id}">
        <div class="rc-top"><span class="mono muted small">${esc(a.codigo)}</span>${tipoAud(a.tipo)}</div>
        <h3>${esc(a.nombre)}</h3>
        <div class="rc-meta">${esc(a.entidad)} · ${fmtLarga(a.fecha)}</div>
        <div class="rc-prog"><div class="pz-bar"><i style="width:${a.total ? Math.round(hechos / a.total * 100) : 0}%"></i></div>
          <span class="small">${a.total ? `${hechos} de ${a.total} cerrados` : 'Sin puntos cargados'}</span></div>
        <div class="rc-pie">${a.abiertos ? `<span class="badge b-warn">${a.abiertos} ${a.tipo === 'futura' ? 'pendientes' : 'abiertas'}</span>` : a.total ? '<span class="badge b-ok">Todo cerrado</span>' : ''}${a.verificar ? `<span class="badge b-recibida">${a.verificar} para verificar</span>` : ''}</div>
      </a>`;
    }).join('') : `<div class="vacio">${d.auditorias.length ? 'Ninguna auditoría coincide con el filtro.' : 'Todavía no hay auditorías cargadas.'}</div>`;
  };
  $('#a-q').oninput = (e) => { R.aud.q = e.target.value.trim(); pintar(); };
  $('#a-tipo').onchange = (e) => { R.aud.tipo = e.target.value; pintar(); };
  $('#a-ent').onchange = (e) => { R.aud.entidad = e.target.value; pintar(); };
  $('#b-guia-ocultar').onclick = () => { $('#guia-aud').classList.add('hidden'); try { localStorage.setItem('calidad_guia_aud', '0'); } catch { } };
  if ($('#b-naud')) $('#b-naud').onclick = () => modalAuditoria(null, d.entidades);
  pintar();
}

function modalAuditoria(a, entidades) {
  const nueva = !a;
  const x = a || { nombre: '', fecha: hoy(), entidad: '', tipo: 'realizada', notas: '' };
  modal(`<h2>${nueva ? 'Nueva auditoría' : 'Editar auditoría'}</h2>
    <form id="f-aud">
      <div class="campo"><label for="au-nom">Nombre de la auditoría / norma *</label><input id="au-nom" required maxlength="160" value="${esc(x.nombre)}" placeholder="Ej. Inspección higiénico-sanitaria SENASA"></div>
      <div class="fila">
        <div class="campo"><label for="au-fecha">Fecha *</label><input type="date" id="au-fecha" required value="${esc(x.fecha)}"></div>
        <div class="campo"><label for="au-ent">Entidad de origen *</label><select id="au-ent">${entidades.map(e => `<option ${e === x.entidad ? 'selected' : ''}>${esc(e)}</option>`).join('')}<option value="__nueva">+ Otra entidad…</option></select></div>
      </div>
      <div class="campo hidden" id="au-nueva-c"><label for="au-nueva">Nueva entidad de origen</label><input id="au-nueva" maxlength="80" placeholder="Ej. Auditoría de cliente Disney"></div>
      <div class="campo"><label>Tipo *</label>
        <div class="opc-tipo">
          <label class="opc"><input type="radio" name="au-tipo" value="realizada" ${x.tipo === 'realizada' ? 'checked' : ''}><b>Auditoría realizada</b><span>Para gestionar las No Conformidades que ya levantó y sus acciones correctivas.</span></label>
          <label class="opc"><input type="radio" name="au-tipo" value="futura" ${x.tipo === 'futura' ? 'checked' : ''}><b>Auditoría futura</b><span>Para listar los requerimientos a cumplir antes de la fecha.</span></label>
        </div></div>
      <div class="campo"><label for="au-notas">Notas</label><textarea id="au-notas" rows="2" placeholder="Alcance, auditor, observaciones generales…">${esc(x.notas || '')}</textarea></div>
      <div class="acciones" style="justify-content:flex-end"><button type="button" class="btn" data-cerrar>Cancelar</button><button class="btn btn-acento" type="submit">${nueva ? 'Crear auditoría' : 'Guardar'}</button></div>
    </form>`, {
    alMontar: (el, cerrar) => {
      $('[data-cerrar]', el).onclick = cerrar;
      const ent = $('#au-ent', el);
      if (nueva && !x.entidad) ent.selectedIndex = 0;
      ent.onchange = () => $('#au-nueva-c', el).classList.toggle('hidden', ent.value !== '__nueva');
      $('#f-aud', el).onsubmit = (e) => { e.preventDefault(); conBoton(e.submitter, async () => {
        const entidad = ent.value === '__nueva' ? $('#au-nueva', el).value.trim() : ent.value;
        const body = { nombre: $('#au-nom', el).value, fecha: $('#au-fecha', el).value, entidad, tipo: $('input[name="au-tipo"]:checked', el)?.value, notas: $('#au-notas', el).value };
        const r = nueva ? await api('/api/auditorias', { method: 'POST', body }) : await api('/api/auditorias/' + a.id, { method: 'PUT', body });
        cerrar(); toast(nueva ? 'Auditoría creada' : 'Guardado');
        if (nueva) location.hash = '#/auditoria/' + r.auditoria.id; else router();
      }); };
    },
  });
}

async function vistaAuditoria(el, id) {
  const d = await api('/api/auditorias/' + id);
  const a = d.auditoria, hs = d.hallazgos;
  const fut = a.tipo === 'futura';
  const nomPunto = fut ? 'requerimiento' : 'hallazgo';
  const abiertos = hs.filter(h => h.estado !== 'cerrada').length;
  el.innerHTML = `
    <a class="volver" href="#/auditorias">${ICO.volver}Auditorías</a>
    <div class="encabezado"><div><div class="rc-top"><span class="mono muted">${esc(a.codigo)}</span>${tipoAud(a.tipo)}</div><h1>${esc(a.nombre)}</h1>
      <p>${esc(a.entidad)} · ${fmtLarga(a.fecha)} · ${hs.length ? `${hs.length - abiertos} de ${hs.length} ${fut ? 'requerimientos cumplidos' : 'puntos cerrados'}` : `sin ${nomPunto}s cargados`}</p>${a.notas ? `<p class="small">${esc(a.notas)}</p>` : ''}</div>
      <div class="acciones">${puedeRegistrar() ? `<button class="btn btn-acento" id="b-nhal">${ICO.mas}${fut ? 'Agregar requerimiento' : 'Agregar hallazgo'}</button><button class="btn" id="b-eaud">${ICO.edit}Editar</button>` : ''}
        ${esAdmin() && !S.ro ? `<button class="btn btn-rojo" id="b-baud" title="Borrar la auditoría">${ICO.trash}</button>` : ''}</div></div>
    ${hs.length ? `<div class="seg" id="h-filtro">${['', 'abierta', 'derivada', 'verificacion', 'cerrada'].map(e => {
      const n = e ? hs.filter(h => h.estado === e).length : hs.length;
      return n || !e ? `<button data-e="${e}" class="${e ? '' : 'on'}">${e ? NC_EST[e].t : 'Todos'}<b>${n}</b></button>` : '';
    }).join('')}</div>` : ''}
    <div id="h-lista" class="hall-lista">${hs.length ? '' : `<div class="panel vacio">Todavía no hay ${nomPunto}s.${puedeRegistrar() ? ` Tocá “${fut ? 'Agregar requerimiento' : 'Agregar hallazgo'}”.` : ''}</div>`}</div>`;
  const pintar = (est) => {
    $('#h-lista').innerHTML = hs.filter(h => !est || h.estado === est).map(h => `
      <article class="hall" data-h="${h.id}" tabindex="0">
        <div class="hall-fotos">${fotoHTML(h.foto_antes, (h.fotos_antes || []).length > 1 ? `Antes · ${h.fotos_antes.length}` : 'Antes')}${fotoHTML(h.foto_despues, 'Después')}</div>
        <div class="hall-cuerpo">
          <div class="rc-top"><span class="mono muted small">${esc(h.codigo)}</span>${badgeNC(h.estado)}</div>
          <h3>${esc(h.titulo)}</h3>
          ${h.descripcion ? `<p class="hall-desc">${esc(h.descripcion)}</p>` : ''}
          <div class="rc-meta">${tagsArea(h)}<span class="tag">${esc(h.clasificacion)}</span>${tagObjetivo(h)}${progresoAreas(h)}<span class="muted small">${h.avances} ${h.avances === 1 ? 'movimiento' : 'movimientos'}</span></div>
        </div>
      </article>`).join('');
    cargarFotos($('#h-lista'));
    $$('[data-h]', $('#h-lista')).forEach(c => { c.onclick = () => modalHallazgo(Number(c.dataset.h)); c.onkeydown = (e) => { if (e.key === 'Enter') c.click(); }; });
  };
  if (hs.length) {
    pintar('');
    $$('#h-filtro button').forEach(b => b.onclick = () => { $$('#h-filtro button').forEach(x => x.classList.toggle('on', x === b)); pintar(b.dataset.e); });
  }
  if ($('#b-nhal')) $('#b-nhal').onclick = () => modalNuevoHallazgo(a, d);
  if ($('#b-eaud')) $('#b-eaud').onclick = async () => modalAuditoria(a, (await api('/api/auditorias')).entidades);
  if ($('#b-baud')) $('#b-baud').onclick = async () => {
    if (!await confirmar(`Se borra "${a.nombre}" con sus ${hs.length} ${nomPunto}s, fotos y movimientos.`, { boton: 'Borrar', peligro: true })) return;
    try { await api('/api/auditorias/' + a.id, { method: 'DELETE' }); toast('Auditoría borrada'); location.hash = '#/auditorias'; } catch (e) { toast(e.message, true); }
  };
}

function modalNuevoHallazgo(a, d) {
  const fut = a.tipo === 'futura';
  modal(`<h2>${fut ? 'Nuevo requerimiento' : 'Nuevo hallazgo'}</h2><p class="muted small" style="margin:-4px 0 12px">${esc(a.codigo)} · ${esc(a.nombre)}</p>
    <form id="f-hal">
      <div class="campo"><label for="h-tit">${fut ? 'Requerimiento' : 'Título del hallazgo'} *</label><input id="h-tit" required maxlength="200" placeholder="${fut ? 'Ej. Registros de control de plagas al día' : 'Ej. Burlete de puerta de cámara 2 con fisuras'}"></div>
      <div class="campo"><label for="h-desc">Descripción y requisito de la norma</label><textarea id="h-desc" rows="3" placeholder="Qué se observó y qué pide la norma"></textarea></div>
      ${fut ? '' : `<div class="campo"><label class="chip-ck inm-ck"><input type="checkbox" id="h-inm"><span><b>Corrección inmediata</b>: se resolvió en el momento, no se deriva a ningún área</span></label></div>`}
      <div class="campo" id="h-areas-c"><label>Áreas que lo resuelven * <span class="muted">(una o varias)</span></label>${chipsArea(d, [], 'h')}</div>
      <div class="campo" id="h-corr-c" hidden><label for="h-corr">Qué se hizo en el momento *</label><textarea id="h-corr" rows="2" placeholder="Ej. Se secó el sector con un colaborador de limpieza"></textarea></div>
      <div class="fila">
        <div class="campo"><label for="h-clas">Clasificación</label><select id="h-clas">${d.clasificaciones.map(x => `<option>${esc(x)}</option>`).join('')}</select></div>
        <div class="campo" id="h-obj-c"><label for="h-obj" title="Fecha de realización objetivo">Fecha objetivo</label><input type="date" id="h-obj"></div>
      </div>
      <div class="fila fila-area">
        <div class="campo"><label>Fotos del “antes” (opcional, hasta ${MAX_FOTOS})</label>${inputFotos('h-foto', 'Sacar o elegir fotos')}</div>
        <div class="campo" id="h-foto2-c" hidden><label>Fotos del “después” (opcional, hasta ${MAX_FOTOS})</label>${inputFotos('h-foto2', 'Sacar o elegir fotos')}</div>
      </div>
      <p class="ayuda" id="h-inm-ayuda" hidden>${esAdmin() ? 'Queda cerrada por Calidad al guardar.' : 'Queda “Lista para verificar”: la cierra la Líder.'}</p>
      <div class="acciones" style="justify-content:flex-end"><button type="button" class="btn" data-cerrar>Cancelar</button><button class="btn btn-acento" type="submit">Guardar</button></div>
    </form>`, {
    alMontar: (el, cerrar) => {
      $('[data-cerrar]', el).onclick = cerrar;
      const foto = campoFotos(el, '#h-foto');
      const foto2 = campoFotos(el, '#h-foto2');
      // 1.7.0: corrección inmediata: en vez de áreas y fecha objetivo, qué se hizo y la foto del después
      const inm = () => !!$('#h-inm', el)?.checked;
      if ($('#h-inm', el)) $('#h-inm', el).onchange = () => {
        const on = inm();
        $('#h-areas-c', el).hidden = on; $('#h-obj-c', el).hidden = on;
        $('#h-corr-c', el).hidden = !on; $('#h-foto2-c', el).hidden = !on; $('#h-inm-ayuda', el).hidden = !on;
        if (on) $('#h-corr', el).focus();
      };
      $('#f-hal', el).onsubmit = (e) => { e.preventDefault();
        if (inm() && !$('#h-corr', el).value.trim()) { toast('Contá qué se hizo en el momento.'); $('#h-corr', el).focus(); return; }
        if (!inm() && !areasElegidas(el, 'h').length) { toast('Elegí al menos un área que lo resuelva.'); return; }
        conBoton(e.submitter, async () => {
        const [fotos_ids, fotos_despues_ids] = await Promise.all([foto(), inm() ? foto2() : []]);
        await api(`/api/auditorias/${a.id}/hallazgos`, { method: 'POST', body: inm()
          ? { titulo: $('#h-tit', el).value, descripcion: $('#h-desc', el).value, inmediata: true, correccion: $('#h-corr', el).value, clasificacion: $('#h-clas', el).value, fotos_ids, fotos_despues_ids }
          : { titulo: $('#h-tit', el).value, descripcion: $('#h-desc', el).value, areas: areasElegidas(el, 'h'), clasificacion: $('#h-clas', el).value, fecha_objetivo: $('#h-obj', el).value || null, fotos_ids } });
        cerrar(); toast(fut ? 'Requerimiento cargado' : 'Hallazgo cargado'); router();
      }); };
    },
  });
}

async function modalHallazgo(id) {
  let d;
  try { d = await api('/api/hallazgos/' + id); } catch (e) { return toast(e.message, true); }
  const h = d.hallazgo, av = d.avances;
  const fut = h.auditoria_tipo === 'futura';
  const despues = [...av].reverse().find(x => (x.fotos || []).length)?.fotos || [];
  // 1.8.0: a qué áreas se puede derivar desde un avance (las que todavía no están a cargo)
  const yaA = h.areas || [];
  const dDer = { areas_grupos: (d.areas_grupos || [{ grupo: '', areas: d.areas || [] }]).map(g => ({ ...g, areas: g.areas.filter(x => !yaA.includes(x)) })) };
  const unaSola = yaA.length === 1 && yaA[0] !== 'Corrección inmediata' ? yaA[0] : null;
  const multi = (h.areas || []).length > 1, listas = h.areas_listas || [];
  const miArea = soloAud() && h.estado !== 'cerrada' && yaA.includes(AREA_AUD), yaListo = multi ? listas.includes(AREA_AUD) : h.estado === 'verificacion';
  // 1.6.0: con varias áreas, "Lista para verificar" no se elige: llega sola cuando todas las áreas terminaron
  const estados = Object.keys(NC_EST).filter(e => (e !== 'cerrada' || esAdmin()) && (!multi || e !== 'verificacion' || h.estado === 'verificacion'));
  const sig = h.estado === 'abierta' ? 'derivada' : h.estado === 'derivada' ? (multi ? 'derivada' : 'verificacion') : h.estado;
  modal(`<div class="rc-top"><span class="mono muted small">${esc(h.codigo)} · ${esc(h.auditoria_codigo)} ${esc(h.auditoria)}</span>${badgeNC(h.estado)}</div>
    <h2 style="margin-top:6px">${esc(h.titulo)}</h2>
    ${h.descripcion ? `<p class="muted" style="white-space:pre-line">${esc(h.descripcion)}</p>` : ''}
    <div class="rc-meta" style="margin-bottom:14px">${tagsArea(h)}<span class="tag">${esc(h.clasificacion)}</span>${tagObjetivo(h)}${h.cerrado_at ? `<span class="muted small">Cerrada por ${esc(persona(h.cerrado_por))} el ${fmtFH(h.cerrado_at)}</span>` : ''}</div>
    <div class="antes-despues">${galeria(h.fotos_antes, 'Antes')}${galeria(despues, 'Después')}</div>
    ${multi ? `<h3 class="sub-t">Áreas a cargo</h3><ul class="areas-avance">${h.areas.map(a => { const fin = [...av].reverse().find(x => x.area === a && x.area_lista === 1);
      return `<li class="${listas.includes(a) ? 'ok' : ''}"><span class="aa-ico">${listas.includes(a) ? '✓' : '○'}</span><b>${esc(a)}</b><span class="muted small">${listas.includes(a) ? `Terminó su parte${fin ? ' · ' + fmtFH(fin.ts) : ''}` : 'Pendiente'}</span></li>`; }).join('')}</ul>` : ''}
    <h3 class="sub-t">Seguimiento</h3>
    <ol class="linea">${av.map(x => `<li><span class="badge ${NC_EST[x.estado]?.c || ''}">${esc(NC_EST[x.estado]?.t || x.estado)}</span>
      ${(x.derivado_a || []).length ? `<span class="tag tag-der">Derivada a ${esc(x.derivado_a.join(', '))}</span>` : ''}
      ${x.area ? `<span class="tag${x.area_lista === 1 ? ' tag-ok' : ''}">${x.area_lista === 1 ? '✓ ' : ''}${esc(x.area)}${x.area_lista === 1 ? ' terminó su parte' : x.area_lista === 0 ? ' vuelve a pendiente' : ''}</span>` : ''}
      <p>${esc(x.comentario)}</p><small class="muted">${fmtFH(x.ts)} · ${esc(persona(x.usuario))}${x.informa ? ` · informó ${esc(x.informa)}` : ''}</small>
      ${(x.fotos || []).length ? `<div class="linea-fotos">${x.fotos.map((f, i) => fotoHTML(f, x.fotos.length > 1 ? `Foto ${i + 1}` : 'Foto del avance')).join('')}</div>` : ''}</li>`).join('')}</ol>
    ${miArea ? `<form id="f-mio" class="av-form">
      <h3 class="sub-t">Registrar avance de ${AREA_AUD}</h3>
      <div class="campo"><label for="av-com">Qué se hizo *</label><textarea id="av-com" rows="2" required maxlength="2000" placeholder="Ej. Se cambió el burlete y se ajustó el cierre de la puerta"></textarea></div>
      <div class="campo"><label>Fotos de cómo quedó (hasta ${MAX_FOTOS})</label>${inputFotos('av-foto', 'Sacar o elegir fotos')}</div>
      <div class="campo"><label class="chip-ck inm-ck"><input type="checkbox" id="av-listo"><span>${yaListo ? '<b>Falta algo más</b>: vuelve a quedar en ejecución' : `<b>Trabajo terminado</b>: ${multi ? `${AREA_AUD} termina su parte` : 'queda lista para que Calidad la verifique'}`}</span></label></div>
      <p class="ayuda">El cierre lo da Calidad después de verificar.</p>
      <div class="acciones" style="justify-content:flex-end"><button type="button" class="btn" data-cerrar>Cerrar</button><button class="btn btn-acento" type="submit">Guardar avance</button></div>
    </form>` : soloAud() && h.estado !== 'cerrada' ? `<p class="muted small">No está derivada a ${AREA_AUD}: solo se puede consultar.</p>` : ''}
    ${S.ro ? '' : `<form id="f-av" class="av-form">
      <h3 class="sub-t">Registrar avance</h3>
      ${multi ? `<div class="fila fila-area">
        <div class="campo"><label for="av-area">Área que informa *</label><select id="av-area">${h.areas.map(a => `<option ${listas.includes(a) ? 'data-lista="1"' : ''} ${a === h.areas.find(x => !listas.includes(x)) ? 'selected' : ''}>${esc(a)}${listas.includes(a) ? ' (terminó)' : ''}</option>`).join('')}</select></div>
        <div class="campo"><label class="lbl-vacio" aria-hidden="true">&nbsp;</label><label class="chip-ck av-lista"><input type="checkbox" id="av-lista" checked><span id="av-lista-t">Con este avance, esta área termina su parte</span></label></div>
      </div>` : ''}
      <div class="campo"><label for="av-com">Qué se hizo o qué se verificó *</label><textarea id="av-com" rows="2" required placeholder="${fut ? 'Ej. Se completaron los registros de octubre y noviembre' : 'Ej. Mantenimiento cambió el burlete y sanitizó el marco'}"></textarea></div>
      <div class="fila">
        <div class="campo"><label for="av-est">Nuevo estado</label><select id="av-est">${estados.map(e => `<option value="${e}" ${e === sig ? 'selected' : ''}>${NC_EST[e].t}</option>`).join('')}</select>
          ${multi ? '<p class="ayuda">Pasa sola a “Lista para verificar” cuando todas las áreas terminan su parte.</p>' : esAdmin() ? '' : '<p class="ayuda">El cierre lo da la Líder: dejala “Lista para verificar”.</p>'}</div>
        <div class="campo"><label for="av-inf">Lo informó (opcional)</label><input id="av-inf" maxlength="80" placeholder="Ej. Jefe de Mantenimiento"></div>
      </div>
      <div class="campo"><label>Fotos del avance / “después” (hasta ${MAX_FOTOS})</label>${inputFotos('av-foto', 'Sacar o elegir fotos')}</div>
      ${h.estado === 'cerrada' ? '' : `<div class="campo"><label class="chip-ck inm-ck"><input type="checkbox" id="av-der"><span><b>Derivar a otra área</b>: por ejemplo, a las inspectoras para que lo verifiquen</span></label></div>
      <div id="av-der-c" class="av-der" hidden>
        <div class="campo"><label>Derivar a * <span class="muted">(una o varias)</span></label>${chipsArea(dDer, [], 'avd')}</div>
        ${unaSola ? `<div class="campo"><label class="chip-ck av-lista"><input type="checkbox" id="av-lista1" checked><span>Con este avance, ${esc(unaSola)} termina su parte</span></label></div>` : ''}
      </div>`}
      <div class="acciones" style="justify-content:space-between">
        <span>${esAdmin() ? `<button type="button" class="btn btn-rojo" id="h-borrar" title="Borrar">${ICO.trash}</button>` : ''}<button type="button" class="btn btn-ghost" id="h-editar">${ICO.edit}Editar datos</button></span>
        <span class="acciones"><button type="button" class="btn" data-cerrar>Cerrar</button><button class="btn btn-acento" type="submit">Guardar avance</button></span></div>
    </form>`}
    ${S.ro && !miArea ? '<div class="acciones" style="justify-content:flex-end"><button type="button" class="btn" data-cerrar>Cerrar</button></div>' : ''}`, {
    ancho: true, foco: false,
    alMontar: (el, cerrar) => {
      cargarFotos(el);
      $$('[data-cerrar]', el).forEach(b => b.onclick = cerrar);
      if (miArea) {
        const foto = campoFotos(el, '#av-foto');
        $('#f-mio', el).onsubmit = (e) => { e.preventDefault(); const comentario = $('#av-com', el).value.trim(); if (!comentario) { toast('Contá qué se hizo.'); return $('#av-com', el).focus(); }
          conBoton(e.submitter, async () => {
            const fotos_ids = await foto();
            await api(`/api/hallazgos/${h.id}/avances`, { method: 'POST', body: { comentario, fotos_ids, ...($('#av-listo', el).checked ? { lista: !yaListo } : {}) } });
            cerrar(); toast('Avance guardado'); router();
          }); };
      }
      if (S.ro) return;
      const foto = campoFotos(el, '#av-foto');
      const deriva = () => !!$('#av-der', el)?.checked;
      if ($('#av-der', el)) $('#av-der', el).onchange = () => {
        $('#av-der-c', el).hidden = !deriva();
        if (deriva() && $('#av-est option[value="derivada"]', el)) $('#av-est', el).value = 'derivada';
      };
      // 1.6.0: si el área elegida ya terminó, la casilla sirve para volverla a pendiente
      const ajustarLista = () => {
        if (!multi) return;
        const ya = $('#av-area', el).selectedOptions[0]?.dataset.lista === '1';
        $('#av-lista-t', el).textContent = ya ? 'Volver a dejar pendiente esta área' : 'Con este avance, esta área termina su parte';
        $('#av-lista', el).checked = !ya;
      };
      if (multi) { $('#av-area', el).onchange = ajustarLista; ajustarLista(); }
      $('#f-av', el).onsubmit = (e) => { e.preventDefault();
        const derivar = deriva() ? areasElegidas(el, 'avd') : [];
        if (deriva() && !derivar.length) { toast('Elegí a qué área se deriva.'); return; }
        conBoton(e.submitter, async () => {
        const fotos_ids = await foto();
        const extra = multi ? { area: $('#av-area', el).value, ...($('#av-lista', el).checked ? { lista: $('#av-area', el).selectedOptions[0]?.dataset.lista !== '1' } : {}) }
          : derivar.length && unaSola ? { lista: !!$('#av-lista1', el)?.checked } : {};
        await api(`/api/hallazgos/${h.id}/avances`, { method: 'POST', body: { comentario: $('#av-com', el).value, estado: $('#av-est', el).value, informa: $('#av-inf', el).value, fotos_ids, ...(derivar.length ? { derivar } : {}), ...extra } });
        cerrar(); toast(derivar.length ? 'Avance guardado y derivado' : 'Avance guardado'); router();
      }); };
      $('#h-editar', el).onclick = () => modalEditarHallazgo(h);
      if ($('#h-borrar', el)) $('#h-borrar', el).onclick = async () => {
        if (!await confirmar(`Se borra "${h.titulo}" con todo su seguimiento.`, { boton: 'Borrar', peligro: true })) return;
        try { await api('/api/hallazgos/' + h.id, { method: 'DELETE' }); toast('Borrado'); router(); } catch (err) { toast(err.message, true); }
      };
    },
  });
}

async function modalEditarHallazgo(h) {
  const d = await api('/api/auditorias/' + h.auditoria_id).catch(e => { toast(e.message, true); return null; });
  if (!d) return;
  modal(`<h2>Editar ${h.auditoria_tipo === 'futura' ? 'requerimiento' : 'hallazgo'}</h2>
    <form id="f-eh">
      <div class="campo"><label for="eh-tit">Título *</label><input id="eh-tit" required maxlength="200" value="${esc(h.titulo)}"></div>
      <div class="campo"><label for="eh-desc">Descripción y requisito de la norma</label><textarea id="eh-desc" rows="3">${esc(h.descripcion || '')}</textarea></div>
      <div class="campo"><label>Áreas que lo resuelven <span class="muted">(una o varias)</span></label>${chipsArea(d, h.areas?.length ? h.areas : [h.area], 'eh')}</div>
      <div class="fila">
        <div class="campo"><label for="eh-clas">Clasificación</label><select id="eh-clas">${d.clasificaciones.map(x => `<option ${x === h.clasificacion ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
        <div class="campo"><label for="eh-obj" title="Fecha de realización objetivo">Fecha objetivo</label><input type="date" id="eh-obj" value="${esc(h.fecha_objetivo || '')}"></div>
      </div>
      <div class="campo"><label>Fotos del “antes” (hasta ${MAX_FOTOS})</label>${inputFotos('eh-foto', 'Agregar fotos')}</div>
      <div class="acciones" style="justify-content:flex-end"><button type="button" class="btn" data-cerrar>Cancelar</button><button class="btn btn-acento" type="submit">Guardar</button></div>
    </form>`, {
    alMontar: (el, cerrar) => {
      $('[data-cerrar]', el).onclick = cerrar;
      const foto = campoFotos(el, '#eh-foto', h.fotos_antes || (h.foto_antes ? [h.foto_antes] : []));
      $('#f-eh', el).onsubmit = (e) => { e.preventDefault(); if (!areasElegidas(el, 'eh').length) { toast('Elegí al menos un área que lo resuelva.'); return; } conBoton(e.submitter, async () => {
        const fotos_ids = await foto();
        await api('/api/hallazgos/' + h.id, { method: 'PUT', body: { titulo: $('#eh-tit', el).value, descripcion: $('#eh-desc', el).value, areas: areasElegidas(el, 'eh'), clasificacion: $('#eh-clas', el).value, fecha_objetivo: $('#eh-obj', el).value || null, fotos_ids } });
        cerrar(); toast('Guardado'); router();
      }); };
    },
  });
}

// ---------------------------------------------------------------------------
//  CONTROL DE RETENCIONES
// ---------------------------------------------------------------------------
async function vistaRetenciones(el, abrir) {
  const d = await api('/api/retenciones');
  const m = d.metricas;
  el.innerHTML = `
    <div class="encabezado"><div><h1>Control de retenciones</h1><p>Materias primas, semielaborados y productos terminados retenidos: el motivo, las acciones de cada área y si se liberan o se rechazan.</p></div>
      <div class="acciones">${puedeRegistrar() ? `<button class="btn btn-acento" id="b-nret">${ICO.mas}Nueva retención</button>` : ''}</div></div>
    ${segRegistros('ret')}
    <div class="kpis kpis5">
      <button class="kpi kpi-btn ${m.activas ? 'alerta' : ''}" data-ft="" data-fe="activos"><div class="et">Retenciones activas</div><div class="val">${m.activas}</div><div class="sub">en curso</div></button>
      <button class="kpi kpi-btn" data-ft="Materia Prima" data-fe="activos"><div class="et">Materia prima</div><div class="val">${m.mp}</div><div class="sub">activas</div></button>
      <button class="kpi kpi-btn" data-ft="Semielaborado" data-fe="activos"><div class="et">Semielaborado</div><div class="val">${m.semi}</div><div class="sub">activas</div></button>
      <button class="kpi kpi-btn" data-ft="Producto Terminado" data-fe="activos"><div class="et">Producto terminado</div><div class="val">${m.pt}</div><div class="sub">activas</div></button>
      <div class="kpi"><div class="et">Acciones pendientes</div><div class="val ${m.tareas ? 'txt-warn' : ''}">${m.tareas}</div><div class="sub">por ejecutar</div></div>
    </div>
    <section class="panel">
      <div class="filtros">
        <div class="campo ancho"><label for="r-q">Buscar</label><div class="campo-buscar">${ICO.search}<input id="r-q" placeholder="Producto, lote, motivo o responsable…" value="${esc(R.ret.q)}"></div></div>
        <div class="campo"><label for="r-tipo">Tipo</label><select id="r-tipo"><option value="">Todos los tipos</option>${d.tipos.map(t => `<option ${t === R.ret.tipo ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
        <div class="campo"><label for="r-est">Estado</label><select id="r-est"><option value="">Todos los estados</option><option value="activos" ${R.ret.estado === 'activos' ? 'selected' : ''}>Solo activos (sin liberar)</option>${Object.entries(RET_EST).map(([k, v]) => `<option value="${k}" ${k === R.ret.estado ? 'selected' : ''}>${v.t}</option>`).join('')}</select></div>
      </div>
      <div id="r-lista" class="reg-grid"></div>
    </section>`;
  const pintar = () => {
    const q = sinTildeR(R.ret.q);
    const lista = d.retenciones.filter(r => (!R.ret.tipo || r.tipo === R.ret.tipo)
      && (!R.ret.estado || (R.ret.estado === 'activos' ? !['liberado', 'rechazado'].includes(r.estado) : r.estado === R.ret.estado))
      && (!q || sinTildeR([r.titulo, r.motivo, r.retiene, r.proximo, r.codigo].join(' ')).includes(q)));
    $('#r-lista').innerHTML = lista.length ? lista.map(r => `
      <article class="reg-card ret-card e-${esc(r.estado)}" data-r="${r.id}" tabindex="0">
        <div class="rc-top"><span class="mono muted small">${esc(r.codigo)}</span><span class="tag">${esc(r.tipo)}</span>${badgeRet(r.estado)}</div>
        <h3>${esc(r.titulo)}</h3>
        <div class="rc-meta">Retenido el ${fmtLarga(r.fecha)}${r.retiene ? ` · ${esc(r.retiene)}` : ''}</div>
        <p class="rc-motivo">${esc(r.motivo)}</p>
        <div class="rc-pie">${r.pendientes ? `<span class="badge b-warn">${r.pendientes} ${r.pendientes === 1 ? 'acción pendiente' : 'acciones pendientes'}</span>` : `<span class="muted small">${r.acciones} ${r.acciones === 1 ? 'acción' : 'acciones'}</span>`}
          <button class="btn btn-ghost btn-chico btn-wa" data-wa="${r.id}" title="Avisar por WhatsApp">${ICO.wa}WhatsApp</button></div>
      </article>`).join('') : `<div class="vacio">${d.retenciones.length ? 'Ninguna retención coincide con el filtro.' : 'No hay retenciones cargadas.'}</div>`;
    $$('[data-r]', $('#r-lista')).forEach(c => { c.onclick = () => modalRetencion(Number(c.dataset.r)); c.onkeydown = (e) => { if (e.key === 'Enter') c.click(); }; });
    $$('[data-wa]', $('#r-lista')).forEach(b => b.onclick = async (e) => { e.stopPropagation(); try { avisarWhatsApp(await api('/api/retenciones/' + b.dataset.wa)); } catch (err) { toast(err.message, true); } });
  };
  $('#r-q').oninput = (e) => { R.ret.q = e.target.value.trim(); pintar(); };
  $('#r-tipo').onchange = (e) => { R.ret.tipo = e.target.value; pintar(); };
  $('#r-est').onchange = (e) => { R.ret.estado = e.target.value; pintar(); };
  $$('.kpi-btn').forEach(b => b.onclick = () => { R.ret.tipo = b.dataset.ft; R.ret.estado = b.dataset.fe; $('#r-tipo').value = R.ret.tipo; $('#r-est').value = R.ret.estado; pintar(); });
  if ($('#b-nret')) $('#b-nret').onclick = () => modalNuevaRetencion(d.tipos);
  pintar();
  if (abrir) { history.replaceState(null, '', location.pathname + location.search + '#/retenciones'); modalRetencion(Number(abrir)); }
}

function modalNuevaRetencion(tipos) {
  modal(`<h2>Nueva retención</h2>
    <form id="f-ret">
      <div class="campo"><label for="rn-tit">Producto y lote *</label><input id="rn-tit" required maxlength="200" placeholder="Ej. Leche entera en polvo 25 kg · pallets 14 y 15 (lote LP-309)"></div>
      <div class="fila">
        <div class="campo"><label for="rn-tipo">Tipo *</label><select id="rn-tipo">${tipos.map(t => `<option>${esc(t)}</option>`).join('')}</select></div>
        <div class="campo"><label for="rn-fecha">Fecha de retención *</label><input type="date" id="rn-fecha" required value="${hoy()}"></div>
      </div>
      <div class="campo"><label for="rn-mot">Motivo de la retención *</label><textarea id="rn-mot" rows="3" required placeholder="Qué se detectó, en qué control y dónde"></textarea></div>
      <div class="fila">
        <div class="campo"><label for="rn-ret">Persona que retiene *</label><input id="rn-ret" required maxlength="80" value="${esc(S.user.nombre)}"></div>
        <div class="campo"><label for="rn-prox">Próximo responsable</label><input id="rn-prox" maxlength="80" placeholder="Ej. Laboratorio"></div>
      </div>
      <div class="campo"><label for="rn-acc">Acción inmediata requerida</label><textarea id="rn-acc" rows="2" placeholder="Ej. Tomar muestra y enviar a laboratorio (queda como acción pendiente)"></textarea></div>
      <div class="campo"><label>Foto (opcional)</label>${inputFoto('rn-foto', 'Sacar o elegir foto')}</div>
      <div class="acciones" style="justify-content:flex-end"><button type="button" class="btn" data-cerrar>Cancelar</button><button class="btn btn-acento" type="submit">Retener</button></div>
    </form>`, {
    alMontar: (el, cerrar) => {
      $('[data-cerrar]', el).onclick = cerrar;
      const foto = campoFoto(el, '#rn-foto');
      $('#f-ret', el).onsubmit = (e) => { e.preventDefault(); conBoton(e.submitter, async () => {
        const foto_id = await foto();
        const r = await api('/api/retenciones', { method: 'POST', body: { titulo: $('#rn-tit', el).value, tipo: $('#rn-tipo', el).value, fecha: $('#rn-fecha', el).value, motivo: $('#rn-mot', el).value, retiene: $('#rn-ret', el).value, proximo: $('#rn-prox', el).value, accion_inmediata: $('#rn-acc', el).value, foto_id } });
        cerrar(); toast('Retención cargada');
        if (location.hash === '#/retenciones') await router();
        else location.hash = '#/retenciones';
        if (await confirmar('¿Querés avisar por WhatsApp ahora?', { boton: 'Avisar por WhatsApp' })) avisarWhatsApp(r);
      }); };
    },
  });
}

async function modalRetencion(id) {
  let d;
  try { d = await api('/api/retenciones/' + id); } catch (e) { return toast(e.message, true); }
  const r = d.retencion, acc = d.acciones;
  const fin = ['liberado', 'rechazado'].includes(r.estado);
  const estados = Object.keys(RET_EST).filter(e => esAdmin() || !['liberado', 'rechazado'].includes(e) || e === r.estado);
  modal(`<div class="rc-top"><span class="mono muted small">${esc(r.codigo)}</span><span class="tag">${esc(r.tipo)}</span>${badgeRet(r.estado)}</div>
    <h2 style="margin-top:6px">${esc(r.titulo)}</h2>
    <p class="muted" style="white-space:pre-line;margin:4px 0 10px">${esc(r.motivo)}</p>
    <div class="ret-datos">
      <div><span>Retenido el</span><b>${fmtLarga(r.fecha)}</b></div>
      <div><span>Retuvo</span><b>${esc(r.retiene || '—')}</b></div>
      <div><span>Próximo responsable</span><b>${esc(r.proximo || '—')}</b></div>
      ${r.cerrado_at ? `<div><span>${r.estado === 'liberado' ? 'Liberado' : 'Rechazado'} por</span><b>${esc(persona(r.cerrado_por))} · ${fmtFH(r.cerrado_at)}</b></div>` : ''}
    </div>
    ${r.foto_id ? `<div class="antes-despues uno">${fotoHTML(r.foto_id, 'Foto de la retención')}</div>` : ''}
    ${S.ro ? '' : `<div class="ret-estado"><label for="re-est">Estado general</label><div class="acciones"><select id="re-est">${estados.map(e => `<option value="${e}" ${e === r.estado ? 'selected' : ''}>${RET_EST[e].e} ${RET_EST[e].t}</option>`).join('')}</select>
      <button class="btn btn-negro" id="re-guardar-est">Cambiar estado</button></div>${esAdmin() ? '' : '<p class="ayuda">Liberar o rechazar el lote lo hace la Líder.</p>'}</div>`}
    <h3 class="sub-t">Acciones y seguimiento</h3>
    <ol class="linea">${acc.map(x => `<li class="${x.estado === 'completada' ? 'hecha' : 'pend'}">
      <div class="acc-fila">${S.ro || fin ? `<span class="acc-ck">${x.estado === 'completada' ? ICO.check : ICO.clock}</span>` : `<button class="acc-ck" data-ck="${x.id}" data-est="${x.estado === 'completada' ? 'pendiente' : 'completada'}" title="${x.estado === 'completada' ? 'Marcar pendiente' : 'Marcar hecha'}">${x.estado === 'completada' ? ICO.check : ICO.clock}</button>`}
        <div><p>${esc(x.descripcion)}</p><small class="muted">${x.area ? `<b>${esc(x.area)}</b> · ` : ''}Resp.: ${esc(x.responsable || '—')} · ${fmtFH(x.ts)}${x.estado === 'completada' ? '' : ' · <b class="txt-warn">pendiente</b>'}</small>
          ${x.foto_id ? `<div class="linea-foto">${fotoHTML(x.foto_id, 'Foto')}</div>` : ''}</div></div></li>`).join('')}</ol>
    ${S.ro || fin ? '' : `<form id="f-acc" class="av-form"><h3 class="sub-t">Agregar acción o resultado</h3>
      <div class="campo"><label for="ac-desc">Acción a realizar / resultado *</label><textarea id="ac-desc" rows="2" required placeholder="Ej. Análisis micro: recuento dentro de especificación"></textarea></div>
      <div class="fila">
        <div class="campo"><label for="ac-resp">Responsable *</label><input id="ac-resp" required maxlength="80" value="${esc(S.user.nombre)}"></div>
        <div class="campo"><label for="ac-area">Área</label><select id="ac-area">${d.areas.map(x => `<option>${esc(x)}</option>`).join('')}</select></div>
        <div class="campo"><label for="ac-est">Estado</label><select id="ac-est"><option value="pendiente">Pendiente de ejecución</option><option value="completada">Hecha</option></select></div>
      </div>
      <div class="campo"><label>Foto (opcional)</label>${inputFoto('ac-foto', 'Sacar o elegir foto')}</div>
      <div class="acciones" style="justify-content:flex-end"><button class="btn btn-acento" type="submit">Agregar</button></div></form>`}
    <div class="acciones" style="justify-content:space-between;margin-top:14px">
      <span>${esAdmin() && !S.ro ? `<button class="btn btn-rojo" id="re-borrar" title="Borrar">${ICO.trash}</button>` : ''}</span>
      <span class="acciones"><button class="btn" id="re-wa">${ICO.wa}Avisar por WhatsApp</button><button class="btn" data-cerrar>Cerrar</button></span></div>`, {
    ancho: true, foco: false,
    alMontar: (el, cerrar) => {
      cargarFotos(el);
      $('[data-cerrar]', el).onclick = cerrar;
      const reabrir = async () => { cerrar(); if (location.hash === '#/retenciones') await router(); modalRetencion(r.id); };
      $('#re-wa', el).onclick = () => avisarWhatsApp(d);
      if ($('#re-guardar-est', el)) $('#re-guardar-est', el).onclick = (e) => conBoton(e.currentTarget, async () => {
        const estado = $('#re-est', el).value;
        if (estado === r.estado) return toast('Ya está en ese estado');
        if (['liberado', 'rechazado'].includes(estado) && !await confirmar(estado === 'liberado' ? `Se libera "${r.titulo}" para producción / venta.` : `Se rechaza "${r.titulo}" (decomiso).`, { boton: estado === 'liberado' ? 'Liberar' : 'Rechazar', peligro: estado === 'rechazado' })) return;
        await api('/api/retenciones/' + r.id, { method: 'PUT', body: { estado } });
        toast('Estado actualizado'); await reabrir();
      });
      $$('[data-ck]', el).forEach(b => b.onclick = () => conBoton(b, async () => {
        await api(`/api/retenciones/${r.id}/acciones/${b.dataset.ck}`, { method: 'PUT', body: { estado: b.dataset.est } }); await reabrir();
      }));
      const fotoAcc = $('#ac-foto', el) ? campoFoto(el, '#ac-foto') : null;
      if ($('#f-acc', el)) $('#f-acc', el).onsubmit = (e) => { e.preventDefault(); conBoton(e.submitter, async () => {
        const foto_id = await fotoAcc();
        await api(`/api/retenciones/${r.id}/acciones`, { method: 'POST', body: { descripcion: $('#ac-desc', el).value, responsable: $('#ac-resp', el).value, area: $('#ac-area', el).value, estado: $('#ac-est', el).value, foto_id } });
        toast('Acción agregada'); await reabrir();
      }); };
      if ($('#re-borrar', el)) $('#re-borrar', el).onclick = async () => {
        if (!await confirmar(`Se borra la retención "${r.titulo}" con todas sus acciones.`, { boton: 'Borrar', peligro: true })) return;
        try { await api('/api/retenciones/' + r.id, { method: 'DELETE' }); toast('Borrada'); router(); } catch (err) { toast(err.message, true); }
      };
    },
  });
}

// Aviso por WhatsApp: arma el mensaje y abre WhatsApp para elegir a quién mandarlo
function textoWhatsApp(d) {
  const r = d.retencion, acc = d.acciones || [];
  const est = RET_EST[r.estado] || { t: r.estado, e: '⚠️' };
  const lineas = acc.map((x, i) => `${i + 1}. ${x.estado === 'completada' ? '✅' : '⏳'} ${x.area ? `*[${x.area}]* ` : ''}${x.descripcion}\n   👤 _Resp.: ${x.responsable || '—'}_`).join('\n');
  return `🚨 *AVISO DE CALIDAD - PRODUCTO RETENIDO* 🚨\n━━━━━━━━━━━━━━━━━━━━\n📌 *Código:* ${r.codigo}\n📦 *Producto / lote:* ${r.titulo}\n🏷️ *Tipo:* ${r.tipo}\n📅 *Fecha de retención:* ${fmtLarga(r.fecha)}\n${est.e} *Estado:* ${est.t}\n\n⚠️ *Motivo:*\n${r.motivo}\n${r.proximo ? `\n👉 *Próximo responsable:* ${r.proximo}\n` : ''}${lineas ? `\n📋 *Acciones:*\n${lineas}\n` : ''}\n_Calidad · Lucciano's_`;
}
function avisarWhatsApp(d) {
  const txt = textoWhatsApp(d);
  modal(`<h2>Avisar por WhatsApp</h2><p class="muted small" style="margin:-4px 0 10px">Revisá el mensaje; podés modificarlo antes de enviarlo.</p>
    <textarea id="wa-txt" rows="12" class="wa-txt">${esc(txt)}</textarea>
    <div class="acciones" style="justify-content:flex-end;margin-top:12px"><button class="btn" id="wa-copiar">${ICO.copy}Copiar</button><button class="btn btn-acento" id="wa-abrir">${ICO.wa}Abrir WhatsApp</button></div>`, {
    foco: false,
    alMontar: (el, cerrar) => {
      $('#wa-copiar', el).onclick = async () => { try { await navigator.clipboard.writeText($('#wa-txt', el).value); toast('Mensaje copiado'); } catch { toast('No se pudo copiar: seleccionalo y copialo a mano', true); } };
      $('#wa-abrir', el).onclick = () => { window.open('https://wa.me/?text=' + encodeURIComponent($('#wa-txt', el).value), '_blank'); cerrar(); };
    },
  });
}

/* ==== Celular (2026-12-09, igual en todas las apps): en el celu cada tabla pasa a tarjetas. Esto le pone a cada
   celda el nombre de su columna (data-l) para que se lea "Columna ... valor". En la compu no cambia nada. ==== */
(function () {
  const celu = window.matchMedia('(max-width: 700px)');
  function etiquetar() {
    if (!celu.matches) return;
    document.querySelectorAll('table:not(.no-tarjeta):not(.tcelu)').forEach(t => {
      if (t.closest('.no-tarjeta, svg')) return;
      if (!t.tBodies.length || !t.offsetWidth) return;
      // Solo las que no entran: una tabla angosta que ya cabe en el celu queda como tabla
      const caja = t.parentElement;
      if (t.offsetWidth <= Math.min(caja ? caja.clientWidth : innerWidth, document.documentElement.clientWidth) + 2) return;
      t.classList.add('tcelu');
    });
    document.querySelectorAll('table.tcelu').forEach(t => {
      const cab = t.tHead && t.tHead.rows.length ? t.tHead.rows[t.tHead.rows.length - 1] : null;
      if (!cab) { t.querySelectorAll('td:not([data-l])').forEach(td => td.setAttribute('data-l', '')); return; }   // sin encabezado: cada celda en su renglón, sin nombre
      const nombres = [];
      for (const th of cab.cells) { const n = (th.textContent || '').replace(/[↑↓↕▲▼]/g, '').trim(); for (let i = 0; i < (th.colSpan || 1); i++) nombres.push(n); }
      for (const tb of [...t.tBodies, ...(t.tFoot ? [t.tFoot] : [])]) for (const tr of tb.rows) {
        let i = 0;
        for (const td of tr.cells) { if (!td.hasAttribute('data-l')) td.setAttribute('data-l', td.colSpan > 1 ? '' : (nombres[i] || '')); i += td.colSpan || 1; }
      }
    });
  }
  let pend = 0;
  const mo = new MutationObserver(() => { if (!pend) pend = requestAnimationFrame(() => { pend = 0; etiquetar(); }); });
  const arrancar = () => { etiquetar(); mo.observe(document.body, { childList: true, subtree: true }); };
  if (document.body) arrancar(); else document.addEventListener('DOMContentLoaded', arrancar);
  celu.addEventListener?.('change', etiquetar);
})();
