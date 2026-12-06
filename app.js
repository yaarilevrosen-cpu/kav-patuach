// קו פתוח — אפליקציית צד לקוח
// כל הנתונים מגיעים מ-Open Bus Stride (הסדנא לידע ציבורי) דרך השרת המקומי

/* ════════════════ כלים ════════════════ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
const TZ = 'Asia/Jerusalem';
// מקומי: דרך השרת עם המטמון. באתר מפורסם (GitHub Pages): ישירות ל-Stride, שמאפשר CORS
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const STRIDE_BASE = LOCAL ? '/stride' : 'https://open-bus-stride-api.hasadna.org.il';
const LOADER = '<div class="loader"><i></i><i></i><i></i><i></i></div>';

const fmtHM = (d) => new Intl.DateTimeFormat('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));
const fmtHMS = (d) => new Intl.DateTimeFormat('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(d));
const israelDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
function israelOffset(d = new Date()) {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value || 'GMT+02:00';
  const m = s.match(/GMT([+-]\d{2}):?(\d{2})?/);
  return m ? `${m[1]}:${m[2] || '00'}` : '+02:00';
}
function dayRange(date = israelDate()) {
  const start = new Date(`${date}T00:00:00${israelOffset()}`);
  return { from: start.toISOString(), to: new Date(start.getTime() + 27 * 3600e3).toISOString() };
}
const yesterday = () => israelDate(new Date(Date.now() - 864e5));
const minutesUntil = (iso) => Math.round((new Date(iso).getTime() - Date.now()) / 60000);

function haversine(a, b) {
  const R = 6371e3, rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const fmtDist = (m) => (m < 950 ? `${Math.round(m / 10) * 10} מ׳` : `${(m / 1000).toFixed(1)} ק״מ`);
const COMPASS = ['צפון', 'צפון־מזרח', 'מזרח', 'דרום־מזרח', 'דרום', 'דרום־מערב', 'מערב', 'צפון־מערב'];
const compass = (deg) => (deg == null ? '—' : COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8]);

let slowToastAt = 0;
async function api(path, params = {}, tries = 2) {
  const slow = setTimeout(() => {
    if (Date.now() - slowToastAt > 60e3) { slowToastAt = Date.now(); toast('השרת של Open Bus Stride איטי כרגע, הנתונים בדרך…'); }
  }, 7000);
  const r = await fetch(`${STRIDE_BASE}/${path}?${qs(params)}`).finally(() => clearTimeout(slow));
  const j = await r.json().catch(() => ({}));
  if (r.status >= 500 && tries > 1) { await new Promise((ok) => setTimeout(ok, 900)); return api(path, params, tries - 1); }
  if (!r.ok) throw new Error(String(j.error || j.detail || `שגיאה ${r.status}`).replace(/Stride \d+: /, '').slice(0, 160));
  return j;
}
// ---- מיקומים חיים: מחושב בצד הלקוח דרך הפרוקסי /stride ----
let latestCache = { t: 0, at: 0 };
async function latestRecordedTime() {
  if (Date.now() - latestCache.at < 20e3 && latestCache.t) return latestCache.t;
  const now = Date.now();
  let t = 0;
  try {
    const rows = await api('siri_vehicle_locations/list', {
      limit: 1, order_by: 'recorded_at_time desc',
      recorded_at_time_from: new Date(now - 3600e3).toISOString(),
      recorded_at_time_to: new Date(now + 120e3).toISOString(),   // בלי גבול עליון נבחרו רשומות שגויות מהעתיד
    });
    if (rows[0]) t = new Date(rows[0].recorded_at_time).getTime();
  } catch { /* נשתמש בהערכה */ }
  if (!t || t > now + 300e3) t = now - 120e3;
  latestCache = { t, at: Date.now() };
  return t;
}
const routeInfo = new Map();
async function enrichLines(refs) {
  const date = israelDate();
  const missing = [...new Set(refs)].filter((l) => l != null && !routeInfo.has(date + ':' + l));
  const chunks = [];
  for (let i = 0; i < missing.length; i += 60) chunks.push(missing.slice(i, i + 60));
  const runChunk = async (chunk) => {
    try {
      const rows = await api('gtfs_routes/list', { date_from: date, date_to: date, line_refs: chunk.join(','), limit: 500 });
      for (const r of rows) routeInfo.set(date + ':' + r.line_ref, r);
      for (const l of chunk) if (!routeInfo.has(date + ':' + l)) routeInfo.set(date + ':' + l, null);
    } catch { /* בלי העשרה */ }
  };
  // עד 3 בקשות במקביל
  const queue = [...chunks];
  await Promise.all([0, 1, 2].map(async () => { while (queue.length) await runChunk(queue.shift()); }));
  return (l) => routeInfo.get(date + ':' + l) || null;
}
async function liveApi(params) {
  const win = Math.min(Number(params.window) || 4, 30);
  const build = (latest) => {
    const q = {
      limit: params.limit || 2500, order_by: 'recorded_at_time desc',
      recorded_at_time_from: new Date(latest - win * 60e3).toISOString(),
      recorded_at_time_to: new Date(latest + 60e3).toISOString(),
    };
    if (params.bbox) {
      const [w, s, e, n] = params.bbox.split(',');
      Object.assign(q, { lon__greater_or_equal: w, lon__lower_or_equal: e, lat__greater_or_equal: s, lat__lower_or_equal: n });
    }
    if (params.line_refs) q.siri_routes__line_ref = params.line_refs;
    return q;
  };
  // קודם מנסים את הדקות האחרונות; רק אם ריק מחפשים מתי היה הדיווח האחרון
  // עיגול הזמן ל-15 שניות: בקשות זהות נענות מהמטמון של השרת המקומי ולא מעמיסות על Stride
  let rows = await api('siri_vehicle_locations/list', build(Math.floor(Date.now() / 15e3) * 15e3));
  let latest = rows.reduce((m, r) => Math.max(m, new Date(r.recorded_at_time).getTime()), 0);
  if (!rows.length) {
    const t = await latestRecordedTime();
    if (Date.now() - t > 5 * 60e3) { rows = await api('siri_vehicle_locations/list', build(t)); latest = t; }
  }
  if (!latest || latest > Date.now() + 300e3) latest = Date.now();
  const seen = new Map();
  for (const r of rows) { const k = r.siri_ride__vehicle_ref || r.siri_ride__id; if (!seen.has(k)) seen.set(k, r); }
  let list = [...seen.values()];
  if (params.only_line) list = list.filter((r) => String(r.siri_route__line_ref) === String(params.only_line));
  if (params.ride_ids) list = list.filter((r) => params.ride_ids.has(r.siri_ride__gtfs_ride_id));
  const info = await enrichLines(list.map((v) => v.siri_route__line_ref));
  return {
    latest: new Date(latest).toISOString(),
    lag_seconds: Math.max(0, Math.round((Date.now() - latest) / 1000)),
    vehicles: list.map((v) => {
      const ri = info(v.siri_route__line_ref) || {};
      return {
        id: String(v.siri_ride__vehicle_ref || v.siri_ride__id), vehicle_ref: v.siri_ride__vehicle_ref,
        lat: v.lat, lon: v.lon, bearing: v.bearing, velocity: v.velocity, recorded_at: v.recorded_at_time,
        line_ref: v.siri_route__line_ref, operator_ref: v.siri_route__operator_ref,
        siri_ride_id: v.siri_ride__id, gtfs_ride_id: v.siri_ride__gtfs_ride_id,
        scheduled_start: v.siri_ride__scheduled_start_time, distance_from_start: v.distance_from_journey_start,
        route_id: ri.id, route_short_name: ri.route_short_name, route_long_name: ri.route_long_name,
        route_type: ri.route_type, agency_name: ri.agency_name || null,
      };
    }),
  };
}
// מנסה את התאריך של היום, ואם אין עדיין נתוני GTFS — את אתמול
async function apiGtfsDated(path, params, keys = ['date_from', 'date_to']) {
  const today = israelDate();
  const p = { ...params, [keys[0]]: today, [keys[1]]: today };
  const rows = await api(path, p);
  if (rows.length) return rows;
  const y = yesterday();
  return api(path, { ...params, [keys[0]]: y, [keys[1]]: y });
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 4200);
}

/* ════════════════ מפעילים וצבעים ════════════════ */
const OP_COLORS = {
  2: '#1F2A44', 3: '#17803D', 4: '#4E9A2A', 5: '#1C4FA8', 6: '#2E7D9A', 7: '#8C5A2B', 8: '#A83279', 10: '#6A4C93',
  14: '#00A39A', 15: '#EE7F00', 16: '#7B3FB2', 18: '#0091C7', 20: '#5C7C2E', 21: '#996B1F', 23: '#4E5D6C', 24: '#78902F',
  25: '#C8102E', 30: '#3767C9', 31: '#2A57B0', 32: '#4A7FE0', 33: '#9B6B00', 34: '#B5179E', 35: '#2C8C6C', 37: '#E0532A',
  38: '#C27C0E', 42: '#D2283F', 44: '#5E548E', 45: '#0F6E7A', 47: '#8E3B46', 49: '#376996', 50: '#6B8F71', 51: '#A0522D', 91: '#555',
};
const PALETTE = ['#17803D', '#1C4FA8', '#EE7F00', '#7B3FB2', '#0091C7', '#C8102E', '#00A39A', '#B5179E', '#996B1F', '#4E5D6C', '#E0532A', '#2C8C6C'];
function opColor(ref) {
  const c = OP_COLORS[ref] || PALETTE[Math.abs(Number(ref) || 0) % PALETTE.length];
  const n = parseInt(c.slice(1), 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return { c, t: lum > 0.68 ? '#141414' : '#fff' };
}
const lnStyle = (ref) => { const { c, t } = opColor(ref); return `--c:${c};--t:${t}`; };
// רכבות מגיעות מ-Stride בלי מספר קו ("NaN")
function lineName(name, ref, type) {
  if (name && name !== 'NaN') return name;
  if (String(ref) === '2' || String(type) === '2') return 'רכבת';
  if (String(type) === '0') return 'רק״ל';
  return '•';
}
const lnBadge = (name, ref, size = '', type) => {
  const n = lineName(name, ref, type);
  return `<span class="ln ${size} ${n.length > 3 && !/^\d+$/.test(n) ? 'ln--word' : ''}" style="${lnStyle(ref)}">${esc(n)}</span>`;
};
let AGENCIES = {};
const opName = (ref, fallback) => fallback || AGENCIES[ref] || `מפעיל ${ref}`;
const opTag = (ref, name) => `<span class="op" style="--c:${opColor(ref).c}"><i></i>${esc(opName(ref, name))}</span>`;

// "מסוף רידינג-תל אביב יפו<->ת. מרכזית-ירושלים-1#"
function parseLong(s) {
  const part = (x = '') => {
    x = x.replace(/-\d+[א-ת]?#?$/, '').replace(/#/g, '').trim();
    const i = x.lastIndexOf('-');
    return i > 0 ? { name: x.slice(0, i).trim(), city: x.slice(i + 1).trim() } : { name: x, city: '' };
  };
  const [a, b] = String(s || '').split('<->');
  const from = part(a), to = part(b);
  const label = (p, other) => (p.city && other.city && p.city !== other.city ? p.city : p.name || p.city);
  return { from, to, toLabel: label(to, from), fromLabel: label(from, to) };
}
const ROUTE_TYPE = { 0: 'רכבת קלה', 1: 'רכבת תחתית', 2: 'רכבת', 3: 'אוטובוס', 715: 'קו גמיש', 8: 'מונית שירות' };

/* ════════════════ מצב ════════════════ */
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('kp:' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('kp:' + k, JSON.stringify(v)); } catch { /* מצב פרטי */ } },
};
const state = {
  view: 'live',
  live: null,
  focus: null,          // { line_ref, label, operator_ref }
  filterOp: null,
  selected: null,
  follow: false,
  busy: false,
  countdown: 20,
  route: null,
  routeStops: [],
  routeTab: 'stops',
  stop: null,
  boardRows: [],
  boardLive: {},
  stopResults: [],
  favLines: store.get('favLines', []),
  favStops: store.get('favStops', []),
};
const REFRESH_SEC = 20;
const DETAIL_ZOOM = 14;

/* ════════════════ מפה ════════════════ */
const map = L.map('map', { zoomControl: false, attributionControl: true, worldCopyJump: false }).setView(store.get('view', [32.0795, 34.7805]), store.get('zoom', 14));
L.control.zoom({ position: 'bottomright' }).addTo(map);
map.attributionControl.setPrefix(false).addAttribution('נתונים: <a href="https://open-bus-stride-api.hasadna.org.il/docs" target="_blank">Open Bus Stride · הסדנא לידע ציבורי</a>');
let tileLayer;
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  store.set('theme', theme);
  if (!tileLayer) tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>' }).addTo(map);
}
setTheme(store.get('theme', 'paper'));

map.createPane('route'); map.getPane('route').style.zIndex = 420;
map.createPane('stops'); map.getPane('stops').style.zIndex = 450;
map.createPane('buses'); map.getPane('buses').style.zIndex = 640;
const canvas = L.canvas({ padding: 0.4, pane: 'buses' });
const stopCanvas = L.canvas({ padding: 0.4, pane: 'stops' });
const layers = {
  route: L.layerGroup().addTo(map),
  stops: L.layerGroup().addTo(map),
  trail: L.layerGroup().addTo(map),
  here: L.layerGroup().addTo(map),
  me: L.layerGroup().addTo(map),
};
function clearOverlays() { Object.entries(layers).forEach(([k, l]) => k !== 'me' && l.clearLayers()); }

/* ════════════════ כלי רכב על המפה ════════════════ */
const vehicles = new Map(); // id -> { v, marker, mode }

function isStale(v) {
  if (!state.live?.latest) return false;
  return new Date(state.live.latest) - new Date(v.recorded_at) > 3 * 60e3;
}
function busIcon(v) {
  const { c, t } = opColor(v.operator_ref);
  const cls = ['bus', state.selected === v.id && 'sel', isStale(v) && 'stale'].filter(Boolean).join(' ');
  const dir = v.bearing != null && v.velocity > 0 ? `<div class="dir" style="transform:rotate(${v.bearing}deg)"></div>` : '';
  return L.divIcon({ className: 'bus-icon', iconSize: [0, 0], html: `<div class="${cls}" style="--c:${c};--t:${t}">${dir}<div class="pill ${lineName(v.route_short_name, v.operator_ref, v.route_type).length > 3 && String(v.operator_ref) === '2' ? 'pill--word' : ''}">${esc(lineName(v.route_short_name, v.operator_ref, v.route_type))}</div></div>` });
}
function makeMarker(v, mode) {
  const ll = [v.lat, v.lon];
  const m = mode === 'pill'
    ? L.marker(ll, { icon: busIcon(v), riseOnHover: true, zIndexOffset: state.selected === v.id ? 1000 : 0 })
    : L.circleMarker(ll, { renderer: canvas, radius: 4.5, weight: 1.2, color: '#fff', fillColor: opColor(v.operator_ref).c, fillOpacity: 1 });
  m.on('click', () => selectVehicle(v.id));
  if (mode === 'dot') m.bindTooltip(`${String(v.operator_ref) === '2' ? '' : 'קו '}${esc(lineName(v.route_short_name, v.operator_ref, v.route_type))}`, { className: 'tt', direction: 'top', offset: [0, -4] });
  return m.addTo(map);
}
function tween(marker, to, ms = 1400) {
  const from = marker.getLatLng();
  if (haversine([from.lat, from.lng], to) > 2500) return marker.setLatLng(to);
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / ms), e = 1 - (1 - k) ** 3;
    marker.setLatLng([from.lat + (to[0] - from.lat) * e, from.lng + (to[1] - from.lng) * e]);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
const visibleByFilter = (v) => !state.filterOp || String(v.operator_ref) === String(state.filterOp);

function renderVehicles(list, { replace = true } = {}) {
  const mode = markerMode();
  const keep = new Set();
  for (const v of list) {
    if (!visibleByFilter(v)) continue;
    keep.add(v.id);
    const cur = vehicles.get(v.id);
    if (cur && cur.mode === mode) {
      const changed = cur.v.route_short_name !== v.route_short_name || cur.v.bearing !== v.bearing || isStale(cur.v) !== isStale(v);
      cur.v = v;
      tween(cur.marker, [v.lat, v.lon]);
      if (mode === 'pill' && changed) cur.marker.setIcon(busIcon(v));
    } else {
      if (cur) map.removeLayer(cur.marker);
      vehicles.set(v.id, { v, mode, marker: makeMarker(v, mode) });
    }
  }
  for (const [id, cur] of vehicles) {
    if ((replace && !keep.has(id)) || !visibleByFilter(cur.v)) { map.removeLayer(cur.marker); vehicles.delete(id); }
  }
}
function refreshIcons() {
  for (const cur of vehicles.values()) {
    if (cur.mode === 'pill') { cur.marker.setIcon(busIcon(cur.v)); cur.marker.setZIndexOffset(state.selected === cur.v.id ? 1000 : 0); }
  }
}

/* ════════════════ רענון חי ════════════════ */
let lastErrToast = 0;
async function refreshLive() {
  const z = map.getZoom();
  $('#zoom-hint').hidden = !(z < DETAIL_ZOOM && z >= 10 && !state.focus && state.view !== 'stop');
  $('#zoom-hint').textContent = 'התקרבו למפה כדי לראות מספרי קווים';
  if (state.busy) { state.pending = true; return; }
  state.pending = false;
  let params;
  if (state.focus) {
    // סינון לפי קו ב-Stride איטי מאוד, לכן מושכים לפי תיבה גאוגרפית ומסננים כאן
    const b = state.focus.bbox || map.getBounds().pad(0.8);
    params = { bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(4)).join(','), window: 4, limit: 5000, only_line: state.focus.line_ref };
  } else {
    if (z < 10) {
      $('#zoom-hint').hidden = false;
      $('#zoom-hint').textContent = 'התקרבו לאזור כדי לטעון אוטובוסים';
      renderVehicles([]); updateStats([]);
      return;
    }
    const b = map.getBounds().pad(0.12);
    params = { bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(5)).join(','), window: z >= 12 ? 4 : 1.5, limit: z >= 12 ? 2500 : 5000 };
  }
  state.busy = true;
  $('#refresh-btn').classList.add('spin');
  if (!state.live) $('#feed-text').textContent = 'טוען מ-Stride…';
  try {
    const data = await liveApi(params);
    state.live = data;
    renderVehicles(data.vehicles);
    updateStats(data.vehicles);
    setFeed(data);
    if (state.selected) {
      const cur = vehicles.get(state.selected);
      if (cur) { renderVCard(cur.v); if (state.follow) map.panTo([cur.v.lat, cur.v.lon], { animate: true }); }
    }
    if (state.view === 'live') renderLiveView();
    if (state.view === 'operators') renderOperatorsView();
    if (state.view === 'route') placeBusesOnTimeline();
  } catch (e) {
    $('#feed').className = 'feed err';
    $('#feed-text').textContent = 'אין חיבור לנתונים';
    if (Date.now() - lastErrToast > 30e3) { toast('לא הצלחנו למשוך מיקומים: ' + e.message); lastErrToast = Date.now(); }
  } finally {
    state.busy = false;
    state.countdown = REFRESH_SEC;
    if (state.pending) setTimeout(refreshLive, 30);
    $('#refresh-btn').classList.remove('spin');
  }
}
function setFeed(data) {
  const lag = data.lag_seconds;
  const f = $('#feed');
  f.className = 'feed ' + (lag < 600 ? 'ok' : 'slow');
  const lagTxt = lag < 90 ? `${lag} שנ׳` : `${Math.round(lag / 60)} דק׳`;
  $('#feed-text').textContent = `חי · עיכוב ${lagTxt}`;
  $('#t-latest').textContent = fmtHMS(data.latest);
  $('#t-lag').textContent = `(לפני ${lagTxt})`;
}
function updateStats(list) {
  const vis = list.filter(visibleByFilter);
  const moving = vis.filter((v) => v.velocity > 2);
  $('#t-count').textContent = vis.length;
  $('#t-speed').textContent = moving.length ? Math.round(moving.reduce((s, v) => s + v.velocity, 0) / moving.length) : '—';
  $('#t-moving').textContent = vis.length ? Math.round((moving.length / vis.length) * 100) : '—';
  $('#t-ops').textContent = new Set(vis.map((v) => v.operator_ref)).size || '—';
}

let moveTimer;
map.on('moveend', () => {
  store.set('view', [map.getCenter().lat, map.getCenter().lng]);
  store.set('zoom', map.getZoom());
  if (state.focus) return;
  clearTimeout(moveTimer);
  moveTimer = setTimeout(refreshLive, 550);
});
function markerMode() { return map.getZoom() >= DETAIL_ZOOM || state.focus || state.view === 'stop' ? 'pill' : 'dot'; }
map.on('zoomend', () => {
  const mode = markerMode();
  for (const [id, cur] of vehicles) if (cur.mode !== mode) { map.removeLayer(cur.marker); vehicles.set(id, { v: cur.v, mode, marker: makeMarker(cur.v, mode) }); }
});

setInterval(() => {
  state.countdown = Math.max(0, state.countdown - 1);
  $('#refresh-count').textContent = state.countdown;
  $('#progress').style.width = `${((REFRESH_SEC - state.countdown) / REFRESH_SEC) * 100}%`;
  if (state.countdown === 0 && !state.busy && !document.hidden) refreshLive();
}, 1000);

/* ════════════════ מיקוד בקו ════════════════ */
function setFocus(f) {
  state.focus = f;
  if (f) $('#zoom-hint').hidden = true;
  const pill = $('#focus-pill');
  if (f) {
    pill.hidden = false;
    pill.innerHTML = `${lnBadge(f.label, f.operator_ref, 'ln--sm')} מציג רק את הקו הזה <button type="button">הצג הכל</button>`;
    pill.querySelector('button').onclick = () => { setFocus(null); };
  } else {
    pill.hidden = true;
  }
  refreshLive();
}

/* ════════════════ כרטיס רכב ════════════════ */
function selectVehicle(id) {
  const prev = state.selected;
  state.selected = id;
  state.follow = false;
  if (prev !== id) layers.trail.clearLayers();
  refreshIcons();
  const cur = vehicles.get(id);
  if (cur) renderVCard(cur.v);
}
function closeVCard() {
  state.selected = null; state.follow = false;
  $('#vcard').hidden = true;
  layers.trail.clearLayers();
  refreshIcons();
}
function renderVCard(v) {
  const el = $('#vcard');
  const n = parseLong(v.route_long_name);
  const speed = v.velocity ?? 0;
  el.style.cssText = lnStyle(v.operator_ref);
  el.hidden = false;
  el.innerHTML = `
    <div class="vc-top">
      ${lnBadge(v.route_short_name, v.operator_ref, '', v.route_type)}
      <div class="meta">
        <div class="to">${esc(n.toLabel || 'יעד לא ידוע')}</div>
        <div class="from">${n.from.name ? `מ${esc(n.from.name)}${n.from.city ? ', ' + esc(n.from.city) : ''} · ` : ''}${esc(opName(v.operator_ref, v.agency_name))}</div>
      </div>
      <button class="x" data-act="close" aria-label="סגירה">×</button>
    </div>
    <div class="vc-facts">
      <div><span>מהירות</span><b>${Math.round(speed)}</b> <small>קמ״ש</small></div>
      <div><span>כיוון</span><b style="font-size:14px">${compass(v.bearing)}</b></div>
      <div><span>דיווח</span><b style="font-size:14px">${fmtHMS(v.recorded_at)}</b></div>
    </div>
    <div class="speedo"><i style="width:${Math.min(100, (speed / 90) * 100)}%"></i></div>
    <div class="vc-facts" style="border-top:1px solid var(--rule);margin-top:-4px">
      <div><span>רכב</span><b style="font-size:13px">${esc(v.vehicle_ref ?? '—')}</b></div>
      <div><span>יצא ב־</span><b style="font-size:13px">${v.scheduled_start ? fmtHM(v.scheduled_start) : '—'}</b></div>
      <div><span>נסע</span><b style="font-size:13px">${v.distance_from_start != null ? fmtDist(v.distance_from_start) : '—'}</b></div>
    </div>
    <div class="vc-actions">
      <button class="btn btn--sm" data-act="route">מסלול הקו</button>
      <button class="btn btn--sm btn--ghost" data-act="trail">איפה עבר</button>
      <button class="btn btn--sm btn--ghost ${state.follow ? 'on' : ''}" data-act="follow">${state.follow ? 'עוקב' : 'עקוב'}</button>
      <button class="btn btn--sm btn--ghost" data-act="focus">רק הקו הזה</button>
    </div>`;
  el.onclick = (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'close') closeVCard();
    if (act === 'follow') { state.follow = !state.follow; if (state.follow) map.flyTo([v.lat, v.lon], Math.max(map.getZoom(), 15)); renderVCard(v); }
    if (act === 'trail') drawTrail(v);
    if (act === 'focus') setFocus({ line_ref: v.line_ref, label: v.route_short_name, operator_ref: v.operator_ref });
    if (act === 'route') { if (v.route_id) openRouteById(v.route_id); else openRouteByLineRef(v.line_ref); }
  };
}
async function drawTrail(v) {
  if (!v.siri_ride_id) return toast('אין מזהה נסיעה לרכב הזה');
  toast('טוען את המסלול שהרכב עבר…');
  try {
    const pts = await api('siri_vehicle_locations/list', { siri_rides__ids: v.siri_ride_id, order_by: 'recorded_at_time asc', limit: 3000 });
    layers.trail.clearLayers();
    const ll = pts.filter((p) => p.lat && p.lon).map((p) => [p.lat, p.lon]);
    if (ll.length < 2) return toast('אין מספיק נקודות לנסיעה הזו');
    L.polyline(ll, { pane: 'route', color: '#fff', weight: 8, opacity: 0.9 }).addTo(layers.trail);
    L.polyline(ll, { pane: 'route', color: '#FF4A1C', weight: 4, dashArray: '2 7', lineCap: 'round' }).addTo(layers.trail);
    L.circleMarker(ll[0], { pane: 'stops', radius: 6, color: '#fff', weight: 2, fillColor: '#141414', fillOpacity: 1 })
      .bindTooltip(`יציאה · ${fmtHM(pts[0].recorded_at_time)}`, { className: 'tt', permanent: true, direction: 'top' }).addTo(layers.trail);
    map.fitBounds(L.latLngBounds(ll), { padding: [60, 60] });
  } catch (e) { toast('שגיאה: ' + e.message); }
}

/* ════════════════ ניווט בין מסכים ════════════════ */
const views = $('#views');
const TAB_OF = { route: 'lines', stop: 'stops' };
function setTab(v) { $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.go === (TAB_OF[v] || v))); }
function go(view, opts = {}) {
  if (view !== 'route' && state.view === 'route') { layers.route.clearLayers(); layers.stops.clearLayers(); if (state.focus) setFocus(null); }
  if (view !== 'stop' && state.view === 'stop') layers.here.clearLayers();
  if (view !== 'stops' && view !== 'stop') layers.stops.clearLayers();
  state.view = view;
  setTab(view);
  views.scrollTop = 0;
  ({ live: renderLiveView, lines: () => renderLinesView(opts), stops: () => renderStopsView(opts), operators: renderOperatorsView, saved: renderSavedView }[view] || (() => {}))();
}
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-go]');
  if (g) { e.preventDefault(); go(g.dataset.go); }
});

/* ════════════════ מסך: חי ════════════════ */
function renderLiveView() {
  const list = (state.live?.vehicles || []).filter(visibleByFilter);
  const moving = list.filter((v) => v.velocity > 2);
  const avg = moving.length ? Math.round(moving.reduce((s, v) => s + v.velocity, 0) / moving.length) : 0;
  const byOp = {};
  for (const v of list) (byOp[v.operator_ref] ||= { n: 0, name: opName(v.operator_ref, v.agency_name) }).n++;
  const ops = Object.entries(byOp).sort((a, b) => b[1].n - a[1].n).slice(0, 8);
  const max = ops[0]?.[1].n || 1;
  const byLine = {};
  for (const v of list) if (v.route_short_name && v.route_short_name !== 'NaN') (byLine[v.line_ref] ||= { n: 0, v }).n++;
  const lines = Object.values(byLine).sort((a, b) => b.n - a.n).slice(0, 18);
  const loaded = !!state.live;

  views.innerHTML = `<section class="view">
    <div class="kicker">עכשיו על הכביש</div>
    <h1 class="h-big">${state.focus ? `קו <em>${esc(state.focus.label)}</em>` : 'מה זז<br/><em>סביבך</em>'}</h1>
    <p class="lede">מיקומי אוטובוסים מכל המפעילים בארץ, על בסיס דיווחי ה-GPS שמגיעים למשרד התחבורה. גררו את המפה, לחצו על אוטובוס.</p>
    <div class="stat-hero">
      <div><b>${loaded ? list.length : '—'}</b><span>כלי רכב באזור</span></div>
      <div><b>${loaded && avg ? avg : '—'}</b><span>קמ״ש ממוצע בתנועה</span></div>
    </div>
    ${!loaded ? LOADER : ''}
    ${ops.length ? `<div class="kicker">מפעילים באזור</div>
      <div class="bars">${ops.map(([ref, o]) => `
        <div class="bar" data-op="${esc(ref)}" style="--c:${opColor(ref).c}">
          <span class="nm">${esc(o.name)}</span><span class="track"><i style="width:${(o.n / max) * 100}%"></i></span><span class="num">${o.n}</span>
        </div>`).join('')}</div>` : ''}
    ${lines.length ? `<div class="kicker" style="margin-top:24px">הקווים הפעילים ביותר כאן</div>
      <div class="top-lines">${lines.map((l) => `<button data-line="${esc(l.v.line_ref)}" title="${esc(parseLong(l.v.route_long_name).toLabel)}">${lnBadge(l.v.route_short_name, l.v.operator_ref, 'ln--sm')}</button>`).join('')}</div>` : ''}
    ${state.filterOp ? `<p class="note">מסונן למפעיל: ${esc(opName(state.filterOp))} · <a href="#" data-clear-op>ביטול</a></p>` : ''}
    <p class="note">הנתונים מגיעים ממערכת SIRI דרך Open Bus Stride של הסדנא לידע ציבורי, בעיכוב של כמה דקות. המיקום על המפה הוא הדיווח האחרון של כל רכב.</p>
  </section>`;
  $$('.bar', views).forEach((b) => (b.onclick = () => toggleOp(b.dataset.op)));
  $$('[data-line]', views).forEach((b) => (b.onclick = () => openRouteByLineRef(b.dataset.line)));
  $('[data-clear-op]', views)?.addEventListener('click', (e) => { e.preventDefault(); toggleOp(state.filterOp); });
}
function toggleOp(ref) {
  state.filterOp = String(state.filterOp) === String(ref) ? null : ref;
  for (const [id, cur] of vehicles) if (!visibleByFilter(cur.v)) { map.removeLayer(cur.marker); vehicles.delete(id); }
  if (state.live) { renderVehicles(state.live.vehicles); updateStats(state.live.vehicles); }
  if (state.view === 'live') renderLiveView();
  if (state.view === 'operators') renderOperatorsView();
  if (state.filterOp) toast(`מציג רק את ${opName(state.filterOp)}`);
}

/* ════════════════ מסך: קווים ════════════════ */
function renderLinesView({ q = '', op = '' } = {}) {
  const ops = Object.entries(AGENCIES).sort((a, b) => a[1].localeCompare(b[1], 'he'));
  views.innerHTML = `<section class="view">
    <div class="kicker">חיפוש קו</div>
    <h1 class="h-big">לאן <em>נוסעים?</em></h1>
    <form class="field" id="line-form">
      <input id="line-q" inputmode="text" placeholder="מספר קו, למשל 480" value="${esc(q)}" autofocus />
      <select id="line-op"><option value="">כל המפעילים</option>${ops.map(([r, n]) => `<option value="${esc(r)}" ${r === op ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
    </form>
    <div class="quick">${['1', '5', '18', '25', '125', '400', '480', '947'].map((n) => `<button data-q="${n}">${n}</button>`).join('')}</div>
    <div id="line-results"></div>
  </section>`;
  const run = () => searchLines($('#line-q').value.trim(), $('#line-op').value);
  $('#line-form').onsubmit = (e) => { e.preventDefault(); run(); };
  $('#line-op').onchange = run;
  $$('.quick button', views).forEach((b) => (b.onclick = () => { $('#line-q').value = b.dataset.q; run(); }));
  if (q) run();
}
async function searchLines(q, op) {
  const out = $('#line-results');
  if (!q) return (out.innerHTML = '');
  out.innerHTML = LOADER;
  try {
    const rows = await apiGtfsDated('gtfs_routes/list', { route_short_name: q, operator_refs: op, limit: 300 });
    if (!rows.length) return (out.innerHTML = `<div class="empty"><b>אין קו ${esc(q)}</b>לא מצאנו קו כזה היום. כדאי לבדוק את המספר או לבחור מפעיל אחר.</div>`);
    rows.sort((a, b) => (a.agency_name || '').localeCompare(b.agency_name || '', 'he') || String(a.route_mkt).localeCompare(String(b.route_mkt)) || String(a.route_direction).localeCompare(String(b.route_direction)) || String(a.route_alternative).localeCompare(String(b.route_alternative)));
    out.innerHTML = `<div class="kicker">${rows.length} כיוונים וחלופות</div><div class="list">${rows.map((r, i) => {
      const n = parseLong(r.route_long_name);
      const alt = r.route_alternative && !['#', '0'].includes(String(r.route_alternative)) ? ` · חלופה ${esc(r.route_alternative)}` : '';
      return `<button class="row" data-i="${i}">
        ${lnBadge(r.route_short_name, r.operator_ref)}
        <div class="main"><div class="t1">${esc(n.fromLabel)} <span class="arrow">←</span> ${esc(n.toLabel)}</div>
        <div class="t2">${esc(r.agency_name)} · ${esc(ROUTE_TYPE[r.route_type] || 'קו')}${alt}</div></div>
        <div class="side">${esc(r.route_mkt)}<br/>dir ${esc(r.route_direction)}</div>
      </button>`;
    }).join('')}</div>`;
    $$('.row', out).forEach((b) => (b.onclick = () => openRoute(rows[b.dataset.i])));
  } catch (e) { out.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* ════════════════ מסך: קו בודד ════════════════ */
async function openRouteById(id) {
  try { openRoute(await api('gtfs_routes/get', { id })); } catch (e) { toast('לא הצלחנו לטעון את הקו: ' + e.message); }
}
async function openRouteByLineRef(lineRef) {
  try {
    const rows = await apiGtfsDated('gtfs_routes/list', { line_refs: lineRef, limit: 1 });
    if (rows[0]) openRoute(rows[0]); else toast('הקו לא נמצא בלוח הזמנים של היום');
  } catch (e) { toast('שגיאה: ' + e.message); }
}
function openRoute(r) {
  closeVCard();
  go('route');
  state.route = r; state.routeStops = []; state.routeRides = null; state.routeTab = 'stops';
  const n = parseLong(r.route_long_name);
  const fav = state.favLines.some((f) => String(f.line_ref) === String(r.line_ref));
  views.innerHTML = `<section class="view" style="${lnStyle(r.operator_ref)}">
    <button class="back" data-go="lines">→ חזרה לחיפוש קווים</button>
    <div class="dhead">
      ${lnBadge(r.route_short_name, r.operator_ref, 'ln--xl')}
      <div class="meta">
        <div class="kicker" style="margin-bottom:4px">${esc(ROUTE_TYPE[r.route_type] || 'קו')} · ${esc(r.agency_name)}</div>
        <div class="to">אל ${esc(n.to.name)}</div>
        <div class="from">${esc(n.to.city)}${n.from.name ? ` · יוצא מ${esc(n.from.name)}, ${esc(n.from.city)}` : ''}</div>
      </div>
      <button class="star ${fav ? 'on' : ''}" id="fav-line" title="שמירה">${STAR}</button>
    </div>
    <div class="facts">
      <div><span>תחנות</span><b id="f-stops">—</b></div>
      <div><span>נסיעות היום</span><b id="f-rides">—</b></div>
      <div><span>על הכביש</span><b id="f-live">—</b></div>
    </div>
    <div class="subtabs" id="rt-tabs">
      <button data-t="stops" class="on">מסלול ותחנות</button>
      <button data-t="deps">יציאות היום</button>
    </div>
    <div id="rt-body">${LOADER}</div>
  </section>`;
  $('#fav-line').onclick = (e) => toggleFavLine(r, e.currentTarget);
  $$('#rt-tabs button').forEach((b) => (b.onclick = () => { state.routeTab = b.dataset.t; $$('#rt-tabs button').forEach((x) => x.classList.toggle('on', x === b)); renderRouteBody(); }));
  setFocus({ line_ref: r.line_ref, label: r.route_short_name, operator_ref: r.operator_ref });
  loadRoute(r);
}
async function loadRoute(r) {
  try {
    const anyRide = (await api('gtfs_rides/list', { gtfs_route_id: r.id, limit: 1 }))[0];
    if (state.route !== r) return;
    if (!anyRide) { $('#rt-body').innerHTML = '<div class="empty"><b>אין נסיעות</b>לקו הזה אין נסיעות מתוכננות היום.</div>'; $('#f-rides').textContent = 0; return; }
    const stops = await api('gtfs_ride_stops/list', { gtfs_ride_ids: anyRide.id, order_by: 'stop_sequence asc', limit: 400 });
    if (state.route !== r) return;
    state.routeStops = stops;
    $('#f-stops').textContent = stops.length;
    drawRoute(stops, r);
    renderRouteBody();
    const pts = stops.filter((x) => x.gtfs_stop__lat).map((x) => [x.gtfs_stop__lat, x.gtfs_stop__lon]);
    if (pts.length && state.focus && String(state.focus.line_ref) === String(r.line_ref)) { state.focus.bbox = L.latLngBounds(pts).pad(0.15); refreshLive(); }
    // יציאות היום = זמני היציאה מהתחנה הראשונה של כל הנסיעות בקו
    if (stops[0]) {
      const range = dayRange(r.date || israelDate());
      const deps = await api('gtfs_ride_stops/list', { gtfs_stop_ids: stops[0].gtfs_stop_id, gtfs_ride__gtfs_route_id: r.id, arrival_time_from: range.from, arrival_time_to: range.to, order_by: 'arrival_time asc', limit: 600 });
      if (state.route !== r) return;
      state.routeRides = deps.map((d) => ({ id: d.gtfs_ride_id, start_time: d.departure_time || d.arrival_time }));
      $('#f-rides').textContent = state.routeRides.length;
      if (state.routeTab === 'deps') renderRouteBody();
    }
  } catch (e) { $('#rt-body').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
function drawRoute(stops, r) {
  layers.route.clearLayers(); layers.stops.clearLayers();
  const { c } = opColor(r.operator_ref);
  const ll = stops.filter((s) => s.gtfs_stop__lat).map((s) => [s.gtfs_stop__lat, s.gtfs_stop__lon]);
  if (!ll.length) return;
  L.polyline(ll, { pane: 'route', color: '#fff', weight: 11, opacity: 0.95, lineJoin: 'round' }).addTo(layers.route);
  L.polyline(ll, { pane: 'route', color: c, weight: 6, lineJoin: 'round' }).addTo(layers.route);
  stops.forEach((s, i) => {
    if (!s.gtfs_stop__lat) return;
    const end = i === 0 || i === stops.length - 1;
    L.marker([s.gtfs_stop__lat, s.gtfs_stop__lon], {
      pane: 'stops',
      icon: L.divIcon({ className: '', iconSize: end ? [18, 18] : [14, 14], html: `<div class="stop-pin ${end ? 'end' : ''}" style="--c:${c}"></div>` }),
    }).bindTooltip(`${esc(s.gtfs_stop__name)} · ${esc(s.gtfs_stop__code)}`, { className: 'tt', direction: 'top', offset: [0, -8] })
      .on('click', () => openStop(stopFromRideStop(s)))
      .addTo(layers.stops);
  });
  map.fitBounds(L.latLngBounds(ll), { paddingTopLeft: [40, 60], paddingBottomRight: [40, 80] });
}
const stopFromRideStop = (s) => ({ id: s.gtfs_stop_id, code: s.gtfs_stop__code, name: s.gtfs_stop__name, city: s.gtfs_stop__city, lat: s.gtfs_stop__lat, lon: s.gtfs_stop__lon });

function renderRouteBody() {
  const body = $('#rt-body');
  if (!body) return;
  if (state.routeTab === 'stops') {
    const s = state.routeStops;
    if (!s.length) return (body.innerHTML = LOADER);
    body.innerHTML = `<div class="timeline">${s.map((x, i) => `
      <div class="tstop" data-i="${i}">
        <span class="seq">${String(i + 1).padStart(2, '0')}</span>
        <span class="nm">${esc(x.gtfs_stop__name)}<small>${esc(x.gtfs_stop__city)}</small></span>
        <span class="code">${esc(x.gtfs_stop__code)}</span>
      </div>`).join('')}</div>`;
    $$('.tstop', body).forEach((el) => (el.onclick = () => openStop(stopFromRideStop(s[el.dataset.i]))));
    placeBusesOnTimeline();
  } else {
    const rides = state.routeRides || [];
    if (state.routeRides === null) return (body.innerHTML = LOADER);
    if (!rides.length) return (body.innerHTML = '<div class="empty"><b>אין יציאות</b>לא מצאנו נסיעות מתוכננות להיום.</div>');
    const now = Date.now();
    const nextIdx = rides.findIndex((r) => new Date(r.start_time).getTime() >= now);
    const groups = {};
    rides.forEach((r, i) => { const h = fmtHM(r.start_time).slice(0, 2); (groups[h] ||= []).push([r, i]); });
    const nextTxt = nextIdx >= 0 ? `היציאה הבאה בעוד ${minutesUntil(rides[nextIdx].start_time)} דק׳ · ${fmtHM(rides[nextIdx].start_time)}` : 'הסתיימו היציאות להיום';
    body.innerHTML = `<p class="note" style="margin:0 0 6px">${nextTxt}</p>` + Object.entries(groups).map(([h, list]) => `
      <div class="hour-h">${h}:00</div>
      <div class="deps">${list.map(([r, i]) => `<div class="dep ${i === nextIdx ? 'next' : new Date(r.start_time).getTime() < now ? 'past' : ''}">${fmtHM(r.start_time)}</div>`).join('')}</div>`).join('');
    body.querySelector('.dep.next')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}
function placeBusesOnTimeline() {
  if (state.view !== 'route' || !state.route) return;
  const list = (state.live?.vehicles || []).filter((v) => String(v.line_ref) === String(state.route.line_ref));
  const fl = $('#f-live'); if (fl) fl.textContent = state.live ? list.length : '—';
  const stops = state.routeStops;
  $$('.tstop .bus-here').forEach((e) => e.remove());
  if (!stops.length || state.routeTab !== 'stops') return;
  const els = $$('.tstop');
  for (const v of list) {
    let best = 0, bd = Infinity;
    stops.forEach((s, i) => { const d = haversine([v.lat, v.lon], [s.gtfs_stop__lat, s.gtfs_stop__lon]); if (d < bd) { bd = d; best = i; } });
    if (bd > 3000 || !els[best] || els[best].querySelector('.bus-here')) continue;
    const tag = document.createElement('span');
    tag.className = 'bus-here'; tag.textContent = '▼'; tag.title = `רכב ${v.vehicle_ref ?? ''} · ${fmtDist(bd)} מהתחנה`;
    tag.onclick = (e) => { e.stopPropagation(); map.flyTo([v.lat, v.lon], 16); selectVehicle(v.id); };
    els[best].appendChild(tag);
  }
}

/* ════════════════ מסך: תחנות ════════════════ */
function renderStopsView({ q = '' } = {}) {
  views.innerHTML = `<section class="view">
    <div class="kicker">חיפוש תחנה</div>
    <h1 class="h-big">מתי <em>מגיע?</em></h1>
    <form class="field" id="stop-form">
      <input id="stop-q" placeholder="קוד תחנה (למשל 21515) או שם עיר" value="${esc(q)}" autofocus />
      <button class="btn">חיפוש</button>
    </form>
    <div class="quick">${['תל אביב יפו', 'ירושלים', 'חיפה', 'באר שבע', 'רמת גן', 'פתח תקווה'].map((n) => `<button data-q="${n}">${n}</button>`).join('')}</div>
    <div id="stop-results"></div>
  </section>`;
  const run = () => searchStops($('#stop-q').value.trim());
  $('#stop-form').onsubmit = (e) => { e.preventDefault(); run(); };
  $$('.quick button', views).forEach((b) => (b.onclick = () => { $('#stop-q').value = b.dataset.q; run(); }));
  if (q) run();
}
async function searchStops(q) {
  const out = $('#stop-results');
  if (!q) return (out.innerHTML = '');
  out.innerHTML = LOADER;
  try {
    const isCode = /^\d+$/.test(q);
    let rows = await apiGtfsDated('gtfs_stops/list', isCode ? { code: q, limit: 20 } : { city: q, limit: 2500 });
    const byCode = new Map();
    for (const r of rows) byCode.set(String(r.code), r);   // אותה תחנה יכולה לחזור כמה פעמים
    rows = [...byCode.values()];
    state.stopResults = rows.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'he'));
    if (!rows.length) return (out.innerHTML = `<div class="empty"><b>לא נמצא</b>${isCode ? 'אין תחנה עם הקוד הזה.' : 'שם העיר צריך להופיע בדיוק כמו במשרד התחבורה, למשל "תל אביב יפו".'}</div>`);
    if (isCode && rows.length === 1) return openStop(rows[0]);
    drawStopResults(rows);
    out.innerHTML = `${rows.length > 12 ? `<div class="field"><input id="stop-filter" placeholder="סינון לפי שם רחוב או מקום (${rows.length} תחנות)" /></div>` : ''}<div id="stop-list"></div>`;
    const paint = (f = '') => {
      const list = f ? rows.filter((s) => (s.name || '').includes(f) || String(s.code).startsWith(f)) : rows;
      $('#stop-list').innerHTML = `<div class="kicker">${list.length} תחנות</div><div class="list">${list.slice(0, 200).map((s) => `
        <button class="row" data-id="${s.id}">
          <span class="ln ln--sm" style="--c:var(--ink);--t:var(--paper);font-family:var(--f-mono);font-size:12px;padding-top:0">${esc(s.code)}</span>
          <div class="main"><div class="t1">${esc(s.name)}</div><div class="t2">${esc(s.city)}</div></div>
        </button>`).join('')}</div>${list.length > 200 ? '<p class="note">מוצגות 200 הראשונות, אפשר לצמצם עם הסינון.</p>' : ''}`;
      $$('#stop-list .row').forEach((b) => (b.onclick = () => openStop(rows.find((s) => String(s.id) === b.dataset.id))));
    };
    paint();
    $('#stop-filter')?.addEventListener('input', (e) => paint(e.target.value.trim()));
  } catch (e) { out.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
function drawStopResults(rows) {
  layers.stops.clearLayers();
  const pts = rows.filter((s) => s.lat).map((s) => {
    L.circleMarker([s.lat, s.lon], { renderer: stopCanvas, pane: 'stops', radius: 4, weight: 1.5, color: '#141414', fillColor: '#FF4A1C', fillOpacity: 1 })
      .bindTooltip(`${esc(s.name)} · ${esc(s.code)}`, { className: 'tt', direction: 'top' })
      .on('click', () => openStop(s)).addTo(layers.stops);
    return [s.lat, s.lon];
  });
  if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 16 });
}

/* ════════════════ מסך: תחנה בודדת ════════════════ */
const STAR = '<svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9 6.8 19.6l1-5.8-4.3-4.1 5.9-.8z"/></svg>';
let boardTimer;
async function openStop(s) {
  if (!s) return;
  closeVCard();
  go('stop');
  state.stop = s; state.boardRows = []; state.boardLive = {};
  const fav = state.favStops.some((f) => String(f.code) === String(s.code));
  views.innerHTML = `<section class="view">
    <button class="back" data-go="stops">→ חזרה לחיפוש תחנות</button>
    <div class="kicker">תחנה ${esc(s.code)} · ${esc(s.city)}</div>
    <div style="display:flex;gap:12px;align-items:flex-start">
      <h1 class="h-big" style="flex:1;font-size:50px">${esc(s.name)}</h1>
      <button class="star ${fav ? 'on' : ''}" id="fav-stop" title="שמירה">${STAR}</button>
    </div>
    <div class="board">
      <div class="board-head"><span>קו · יעד</span><span id="board-clock">${fmtHM(Date.now())}</span><span>הגעה</span></div>
      <div id="board-rows">${LOADER}</div>
    </div>
    <p class="note">זמני ההגעה לפי לוח הזמנים המתוכנן. כשיש אוטובוס על הכביש שמשויך לנסיעה, מופיע לידו סימון <span style="color:var(--go);font-weight:600">חי</span> עם המרחק שלו מהתחנה.</p>
  </section>`;
  $('#fav-stop').onclick = (e) => toggleFavStop(s, e.currentTarget);
  layers.here.clearLayers();
  if (s.lat) {
    L.marker([s.lat, s.lon], { pane: 'stops', icon: L.divIcon({ className: '', iconSize: [22, 22], html: '<div class="here-pin"></div>' }) }).addTo(layers.here);
    map.flyTo([s.lat, s.lon], 16, { duration: 0.8 });
  }
  await loadBoard(s);
  clearInterval(boardTimer);
  boardTimer = setInterval(() => { if (state.view === 'stop' && state.stop === s) { $('#board-clock').textContent = fmtHM(Date.now()); renderBoard(); } else clearInterval(boardTimer); }, 30e3);
}
async function loadBoard(s) {
  try {
    let stopId = s.id;
    const now = Math.floor(Date.now() / 60e3) * 60e3;
    let rows = await api('gtfs_ride_stops/list', { gtfs_stop_ids: stopId, arrival_time_from: new Date(now - 2 * 60e3).toISOString(), arrival_time_to: new Date(now + 150 * 60e3).toISOString(), order_by: 'arrival_time asc', limit: 120 });
    // מזהה התחנה משתנה מיום ליום: אם אין תוצאות, מאתרים את המזהה של היום לפי הקוד
    if (!rows.length && s.code) {
      const today = await apiGtfsDated('gtfs_stops/list', { code: s.code, limit: 1 });
      if (today[0] && today[0].id !== stopId) {
        stopId = today[0].id;
        rows = await api('gtfs_ride_stops/list', { gtfs_stop_ids: stopId, arrival_time_from: new Date(now - 2 * 60e3).toISOString(), arrival_time_to: new Date(now + 150 * 60e3).toISOString(), order_by: 'arrival_time asc', limit: 120 });
      }
    }
    if (state.stop !== s) return;
    state.boardRows = rows;
    renderBoard();
    attachLive(s, rows);
  } catch (e) { $('#board-rows').innerHTML = `<div class="err" style="margin:12px">${esc(e.message)}</div>`; }
}
function renderBoard() {
  const el = $('#board-rows');
  if (!el) return;
  const rows = state.boardRows.filter((r) => minutesUntil(r.arrival_time || r.departure_time) >= -1);
  if (!rows.length) return (el.innerHTML = '<div class="empty" style="color:#8E8676"><b style="color:#F3E9D2">שקט כאן</b>אין הגעות מתוכננות בשעתיים הקרובות.</div>');
  el.innerHTML = rows.map((r, i) => {
    const t = r.arrival_time || r.departure_time;
    const m = minutesUntil(t);
    const n = parseLong(r.gtfs_route__route_long_name);
    const lv = state.boardLive[r.gtfs_ride_id];
    return `<div class="brow" data-i="${i}">
      ${lnBadge(r.gtfs_route__route_short_name, r.gtfs_route__operator_ref, 'ln--sm')}
      <div class="dest"><b>${esc(n.toLabel)}</b><small>${esc(opName(r.gtfs_route__operator_ref, r.gtfs_route__agency_name))}${lv ? ` <span class="live-tag">חי · ${fmtDist(lv.dist)}</span>` : ''}</small></div>
      <div class="eta ${m <= 1 ? 'now' : ''}"><b>${m <= 1 ? 'עכשיו' : m + '′'}</b><small>${fmtHM(t)}</small></div>
    </div>`;
  }).join('');
  $$('.brow', el).forEach((b) => (b.onclick = () => {
    const r = rows[b.dataset.i];
    const lv = state.boardLive[r.gtfs_ride_id];
    if (lv) { map.flyTo([lv.v.lat, lv.v.lon], 16); if (!vehicles.has(lv.v.id)) renderVehicles([lv.v], { replace: false }); selectVehicle(lv.v.id); }
    else openRouteById(r.gtfs_ride__gtfs_route_id);
  }));
}
async function attachLive(s, rows) {
  if (!s.lat) return;
  const ids = new Set(rows.map((r) => r.gtfs_ride_id));
  let all = [];
  try {
    const d = await liveApi({ bbox: [s.lon - 0.2, s.lat - 0.17, s.lon + 0.2, s.lat + 0.17].map((n) => n.toFixed(4)).join(','), window: 3, limit: 5000, ride_ids: ids });
    all = d.vehicles;
  } catch { return; }
  if (state.stop !== s) return;
  for (const v of all) state.boardLive[v.gtfs_ride_id] = { v, dist: haversine([v.lat, v.lon], [s.lat, s.lon]) };
  const mine = Object.values(state.boardLive).map((x) => x.v);
  if (mine.length) renderVehicles(mine, { replace: false });
  renderBoard();
}

/* ════════════════ מסך: מפעילים ════════════════ */
function renderOperatorsView() {
  const counts = {};
  for (const v of state.live?.vehicles || []) counts[v.operator_ref] = (counts[v.operator_ref] || 0) + 1;
  const ops = Object.entries(AGENCIES).map(([ref, name]) => ({ ref, name, n: counts[ref] || 0 })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'he'));
  views.innerHTML = `<section class="view">
    <div class="kicker">${ops.length} מפעילים פעילים היום</div>
    <h1 class="h-big">מי <em>מפעיל</em><br/>את הקווים</h1>
    <p class="lede">לחיצה על מפעיל מסננת את המפה רק לאוטובוסים שלו. המספר הוא כמות כלי הרכב באזור שבתצוגה.</p>
    ${!ops.length ? LOADER : `<div class="opgrid">${ops.map((o) => `
      <button class="opcard ${String(state.filterOp) === o.ref ? 'on' : ''}" data-op="${esc(o.ref)}" style="--c:${opColor(o.ref).c}">
        <div><b>${esc(o.name)}</b><span>מפעיל ${esc(o.ref)}</span></div>
        <div class="n">${o.n || '·'}</div>
      </button>`).join('')}</div>`}
  </section>`;
  $$('.opcard', views).forEach((b) => (b.onclick = () => toggleOp(b.dataset.op)));
}

/* ════════════════ מסך: שמורים ════════════════ */
function toggleFavLine(r, btn) {
  const i = state.favLines.findIndex((f) => String(f.line_ref) === String(r.line_ref));
  if (i >= 0) state.favLines.splice(i, 1);
  else state.favLines.unshift({ line_ref: r.line_ref, operator_ref: r.operator_ref, route_short_name: r.route_short_name, route_long_name: r.route_long_name, agency_name: r.agency_name });
  store.set('favLines', state.favLines);
  btn.classList.toggle('on', i < 0);
  toast(i < 0 ? `קו ${r.route_short_name} נשמר` : 'הוסר מהשמורים');
}
function toggleFavStop(s, btn) {
  const i = state.favStops.findIndex((f) => String(f.code) === String(s.code));
  if (i >= 0) state.favStops.splice(i, 1);
  else state.favStops.unshift({ code: s.code, name: s.name, city: s.city, lat: s.lat, lon: s.lon, id: s.id });
  store.set('favStops', state.favStops);
  btn.classList.toggle('on', i < 0);
  toast(i < 0 ? `התחנה "${s.name}" נשמרה` : 'הוסרה מהשמורים');
}
function renderSavedView() {
  const L1 = state.favLines, S1 = state.favStops;
  views.innerHTML = `<section class="view">
    <div class="kicker">שמור במחשב הזה</div>
    <h1 class="h-big">הקווים<br/><em>שלך</em></h1>
    ${!L1.length && !S1.length ? `<div class="empty"><b>עוד ריק כאן</b>לחצו על הכוכב בעמוד של קו או של תחנה כדי לשמור אותם.</div>` : ''}
    ${L1.length ? `<div class="kicker" style="margin-top:8px">קווים</div><div class="list">${L1.map((f, i) => {
      const n = parseLong(f.route_long_name);
      return `<button class="row" data-line="${i}">${lnBadge(f.route_short_name, f.operator_ref)}<div class="main"><div class="t1">אל ${esc(n.toLabel)}</div><div class="t2">${esc(f.agency_name)}</div></div></button>`;
    }).join('')}</div>` : ''}
    ${S1.length ? `<div class="kicker" style="margin-top:24px">תחנות</div><div class="list">${S1.map((s, i) => `
      <button class="row" data-stop="${i}"><span class="ln ln--sm" style="--c:var(--ink);--t:var(--paper);font-family:var(--f-mono);font-size:12px;padding-top:0">${esc(s.code)}</span>
      <div class="main"><div class="t1">${esc(s.name)}</div><div class="t2">${esc(s.city)}</div></div></button>`).join('')}</div>` : ''}
  </section>`;
  $$('[data-line]', views).forEach((b) => (b.onclick = () => openRouteByLineRef(L1[b.dataset.line].line_ref)));
  $$('[data-stop]', views).forEach((b) => (b.onclick = () => openStop(S1[b.dataset.stop])));
}

/* ════════════════ חיפוש עליון ════════════════ */
$('#omni').onsubmit = (e) => {
  e.preventDefault();
  const q = $('#omni-input').value.trim();
  if (!q) return;
  $('#omni-input').blur();
  if (/^\d{5,6}$/.test(q)) go('stops', { q });
  else if (/^\d{1,4}[א-תa-zA-Z]?$/.test(q)) go('lines', { q });
  else go('stops', { q });
};
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); $('#omni-input').focus(); }
  if (e.key === 'Escape') closeVCard();
});

/* ════════════════ כפתורים ושעון ════════════════ */
$('#theme-btn').onclick = () => setTheme(document.documentElement.dataset.theme === 'night' ? 'paper' : 'night');
$('#refresh-btn').onclick = () => refreshLive();
$('#locate-btn').onclick = () => {
  if (!navigator.geolocation) return toast('הדפדפן לא תומך באיתור מיקום');
  toast('מאתר מיקום…');
  navigator.geolocation.getCurrentPosition((p) => {
    const ll = [p.coords.latitude, p.coords.longitude];
    layers.me.clearLayers();
    L.marker(ll, { icon: L.divIcon({ className: '', iconSize: [18, 18], html: '<div class="me-pin"></div>' }) }).bindTooltip('אתם כאן', { className: 'tt' }).addTo(layers.me);
    if (state.focus) setFocus(null);
    map.flyTo(ll, 15);
  }, () => toast('לא קיבלנו הרשאה למיקום'), { enableHighAccuracy: true, timeout: 10e3 });
};
function tickClock() {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()).split(':');
  $('#clock').innerHTML = `${p[0]}:${p[1]}<small>:${p[2]}</small>`;
}
setInterval(tickClock, 1000); tickClock();

/* ════════════════ הפעלה ════════════════ */
(async function boot() {
  go('live');
  refreshLive();
  try {
    const ag = await apiGtfsDated('gtfs_agencies/list', { limit: 200 });
    AGENCIES = Object.fromEntries(ag.map((a) => [a.operator_ref, a.agency_name]));
    if (state.view === 'operators') renderOperatorsView();
    if (state.view === 'live') renderLiveView();
  } catch { /* לא קריטי */ }
})();
