'use strict';
/* Nikiti Bus: ônibus de Niterói em tempo real. Sem servidor próprio: o navegador fala direto com a Prefeitura. */
const STREAM = 'https://gemeo.niteroi.rj.gov.br/api/realtime/stream';
const SIG = 'https://sig.niteroi.rj.gov.br/server/rest/services/Hosted/';
const ROUTES = SIG + 'RotasMobNit/FeatureServer/0/query?where=1%3D1&outFields=tx_numerolinha,tx_nomelinha,tx_sentido&outSR=4326&f=geojson&maxAllowableOffset=0.00008&geometryPrecision=5';
const STOPS = SIG + 'Paradas_de_%C3%94nibus/FeatureServer/0/query?where=1%3D1&outFields=tx_parada,tx_uuid&outSR=4326&f=geojson&geometryPrecision=6';
const CAMS = 'https://services8.arcgis.com/TpaOLI1HCh5AcRQB/arcgis/rest/services/NITTRANS_P_CAMERAS/FeatureServer/0/query?where=1%3D1&outFields=camera_code,camera_name&outSR=4326&f=geojson';
const CAM_VIDEO = code => `https://appnittrans.niteroi.rj.gov.br:8888/${code}/last_video.mp4?t=${Date.now()}`;   // último minuto gravado
const HEAVY_CAMS = ['000012', '000013', '000024', '000030'];   // 12 a 36 MB por minuto em 31/12/2026 (as outras: ~1 a 7 MB)
const CAM_ROUNDS = 5;        // minutos seguidos antes de perguntar se continua, para poupar dados
const NIT = '#b8431a', OCE = '#0f5c9c';
const PALETTE = ['#0f5c9c', '#b8431a', '#1d7a46', '#8a3a9c', '#a8174f', '#7a5a00', '#0b7580', '#4d4fb8'];
const STALE_S = 90;          // a fonte manda posições a cada ~30 s
const PER_LINE = 3;          // próximos ônibus de cada linha na previsão
const SPEED_M_MIN = 250;     // mediana medida em 30/12/2026 (15 km/h); metade dos ônibus ficou entre 170 e 340

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plain = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const lineKey = s => String(s ?? '').toUpperCase().replace(/[-\s]/g, '');
const count = n => n === 0 ? 'nenhum ônibus agora' : n === 1 ? '1 ônibus agora' : `${n} ônibus agora`;
const title = s => String(s ?? '').toLowerCase().replace(/(^|[\s(/])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/ X /g, ' x ');
const metres = (a, b) => Math.hypot((a[0] - b[0]) * 102600, (a[1] - b[1]) * 110900);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('nikiti.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('nikiti.' + k, JSON.stringify(v)); } catch { /* cheio ou bloqueado */ } },
};

const buses = new Map();     // uuid -> {id, line, pos, from, angle, ...}
const lines = new Map();     // linha -> {key, name}
let routes = [], stops = [];
let cams = [], favCams = store.get('favCams', []), tab = 'bus';
let favStops = store.get('favStops', []);
let favs = store.get('favs', []), selected = store.get('selected', []);
let lastUpdate = 0, picked = null, mapReady = false, connected = false;

const dark = matchMedia('(prefers-color-scheme: dark)');
const lineColor = k => PALETTE[selected.indexOf(k) % PALETTE.length];
const busColor = b => selected.includes(b.line) ? lineColor(b.line) : b.nit ? NIT : OCE;
const visible = b => !selected.length || selected.includes(b.line);

/* ---------- mapa ---------- */
const map = new maplibregl.Map({
  container: 'map', center: [-43.095, -22.905], zoom: 12, minZoom: 10, maxZoom: 18,
  style: styleUrl(), attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false,
});
map.touchZoomRotate.disableRotation();
function styleUrl() { return `https://tiles.openfreemap.org/styles/${dark.matches ? 'dark' : 'positron'}`; }
dark.addEventListener('change', () => { mapReady = false; map.setStyle(styleUrl(), { diff: false }); });
const empty = () => ({ type: 'FeatureCollection', features: [] });

map.on('style.load', () => {
  for (const s of ['routes', 'stops', 'buses', 'cams']) map.addSource(s, { type: 'geojson', data: empty() });
  map.addLayer({ id: 'routes', type: 'line', source: 'routes', layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2.5, 16, 6], 'line-opacity': dark.matches ? .8 : .5 } });
  map.addLayer({ id: 'stops', type: 'circle', source: 'stops', minzoom: selected.length ? 13 : 15,
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 2.5, 16, 7], 'circle-color': '#fff', 'circle-stroke-color': '#44525e', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'buses', type: 'symbol', source: 'buses', filter: ['!=', ['get', 'arrow'], ''],
    layout: { 'icon-image': ['get', 'arrow'], 'icon-rotate': ['get', 'angle'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-size': size() } });
  map.addLayer({ id: 'labels', type: 'symbol', source: 'buses',
    layout: { 'icon-image': ['get', 'badge'], 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-size': size() } });
  map.addLayer({ id: 'cams', type: 'symbol', source: 'cams',
    layout: { 'icon-image': 'cam|#5b3fa8', 'icon-allow-overlap': true, 'icon-size': size() } });
  mapReady = true;
  drawRoutes(); drawBuses(); drawCams(); showLayers();
});
function size() { return ['interpolate', ['linear'], ['zoom'], 11, .6, 14, 1]; }

// Ícones desenhados sob demanda: "arrow|cor" (ponta que gira) e "badge|cor|linha" (número, sempre de pé).
map.on('styleimagemissing', ({ id }) => {
  const [kind, color, text] = id.split('|');
  if (map.hasImage(id) || !['arrow', 'badge', 'cam'].includes(kind)) return;
  const px = 52, r = 3, c = document.createElement('canvas'); c.width = c.height = px * r;
  const g = c.getContext('2d'); g.scale(r, r); g.translate(px / 2, px / 2);
  g.fillStyle = color; g.strokeStyle = '#fff'; g.lineWidth = 2; g.lineJoin = 'round';
  if (kind === 'arrow') {
    g.beginPath(); g.moveTo(0, -24); g.lineTo(9, -11); g.lineTo(-9, -11); g.closePath(); g.stroke(); g.fill();
  } else {
    g.beginPath(); g.arc(0, 0, 15, 0, 7); g.fill(); g.stroke();
    g.fillStyle = '#fff';
    if (kind === 'cam') { g.fillRect(-8, -5, 11, 10); g.beginPath(); g.moveTo(4, -1); g.lineTo(9, -5); g.lineTo(9, 5); g.lineTo(4, 1); g.fill(); return map.addImage(id, g.getImageData(0, 0, c.width, c.height), { pixelRatio: r }); }
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `700 ${text.length > 3 ? 10 : text.length > 2 ? 12 : 15}px system-ui,"Segoe UI",Roboto,sans-serif`; g.fillText(text, 0, .8);
  }
  map.addImage(id, g.getImageData(0, 0, c.width, c.height), { pixelRatio: r });
});

function drawBuses(t = 1) {
  if (!mapReady) return;
  const features = [];
  for (const b of buses.values()) {
    if (!visible(b)) continue;
    const color = busColor(b);
    const at = [b.from[0] + (b.pos[0] - b.from[0]) * t, b.from[1] + (b.pos[1] - b.from[1]) * t];
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: at },
      properties: { id: b.id, angle: b.angle ?? 0, arrow: b.angle === null ? '' : `arrow|${color}`, badge: `badge|${color}|${b.line}` } });
  }
  map.getSource('buses').setData({ type: 'FeatureCollection', features });
}
let frame = 0;
function glide() {            // desliza até a nova posição em vez de pular
  cancelAnimationFrame(frame);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) return drawBuses();
  const t0 = performance.now();
  const step = now => { const t = Math.min(1, (now - t0) / 1200); drawBuses(1 - (1 - t) ** 3); if (t < 1) frame = requestAnimationFrame(step); };
  frame = requestAnimationFrame(step);
}

function drawRoutes() {
  if (!mapReady) return;
  const show = routes.filter(r => selected.includes(r.line));
  map.getSource('routes').setData({ type: 'FeatureCollection', features: show.map(r => ({ type: 'Feature', geometry: r.geometry, properties: { color: lineColor(r.line) } })) });
  map.setLayerZoomRange('stops', selected.length ? 13 : 15, 24);
  const near = selected.length ? stops.filter(s => stopLines(s).some(k => selected.includes(k))) : stops;
  map.getSource('stops').setData({ type: 'FeatureCollection', features: near.map(s => ({ type: 'Feature', geometry: { type: 'Point', coordinates: s.pos }, properties: { id: s.id } })) });
}

/* ---------- pontos x linhas (por proximidade do trajeto: não achei essa relação publicada) ---------- */
function drawCams() { if (mapReady) map.getSource('cams').setData({ type: 'FeatureCollection', features: cams.map(c => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c.pos }, properties: { id: c.id } })) }); }
function showLayers() { for (const l of ['routes', 'stops', 'buses', 'labels', 'cams']) map.setLayoutProperty(l, 'visibility', (l === 'cams') === (tab === 'cam') ? 'visible' : 'none'); }
function stopLines(s) { return s.lines ??= [...new Set(stopPasses(s).map(x => x.route.line))].sort(byNumber); }
function stopPasses(s) { return s.passes ??= routes.map(route => ({ route, at: Geo.passes(route.path, s.pos) })).filter(x => x.at.length); }
// Próximos ônibus: metros que faltam pelo trajeto, divididos pela velocidade média.
function arrivals(s) {
  const best = new Map();
  for (const { route, at } of stopPasses(s)) {
    for (const b of buses.values()) {
      if (b.line !== route.line || (b.way && route.way && b.way !== route.way && route.way !== 'Circular')) continue;
      if (!b.way && b.angle === null) continue;      // sem sentido nem rumo: não dá para saber se vem ou vai
      const here = Geo.locate(route.path, b.pos, b.angle) || (b.way && Geo.locate(route.path, b.pos, null)); if (!here) continue;
      const left = Math.min(...at.map(x => x - here.at).filter(d => d > -40)); if (!Number.isFinite(left)) continue;
      if (!best.has(b.id) || left < best.get(b.id).left) best.set(b.id, { bus: b, left: Math.max(0, left), parked: here.at < 150 && left > 150 && stillMin(b) >= 1 });
    }
  }
  const all = [...best.values()].sort((a, b) => a.left - b.left), n = {};
  return { next: all.filter(x => !x.parked && (n[x.bus.line] = (n[x.bus.line] || 0) + 1) <= PER_LINE), parked: all.filter(x => x.parked).length };
}
const eta = m => { const t = Math.round(m / SPEED_M_MIN); return m < 150 ? 'chegando' : `~${Math.max(1, t)} min`; };
const stillMin = b => Math.floor((Date.now() - b.since) / 60000);
function byNumber(a, b) { return a.localeCompare(b, 'pt', { numeric: true }); }

/* ---------- dados ---------- */
let stream;
function connect() {
  stream?.close();
  stream = new EventSource(STREAM);
  stream.addEventListener('bus-update', e => { try { onBuses(JSON.parse(e.data).features); } catch (err) { console.error('Atualização inválida', err); } });
  stream.onopen = () => { connected = true; tick(); };
  stream.onerror = () => { connected = false; tick(); if (stream.readyState === EventSource.CLOSED) setTimeout(connect, 5000); };
}
function onBuses(features) {
  if (!Array.isArray(features)) return;
  const now = Date.now(), seen = new Set();
  for (const { attributes: a, geometry: g } of features) {
    if (!a?.uuid || !Number.isFinite(g?.x) || !Number.isFinite(g?.y)) continue;
    const pos = [g.x, g.y], old = buses.get(a.uuid), line = lineKey(a.linha) || '?';   // alguns vêm sem linha
    const moved = !old || metres(old.pos, pos) > 15;
    seen.add(a.uuid);
    buses.set(a.uuid, {
      id: a.uuid, line, pos, from: old && metres(old.pos, pos) < 1500 ? old.pos : pos, angle: heading(a, pos, line, old),
      nit: /transnit/i.test(a.consorcio), consorcio: a.consorcio, jam: a.isInJam,
      dest: destination(a), way: a.sentido, since: moved ? now : old.since,
    });
    if (line !== '?' && !lines.has(line)) lines.set(line, { key: line, name: title(a.nomeLinha) });
  }
  for (const id of buses.keys()) if (!seen.has(id)) buses.delete(id);
  lastUpdate = now;
  glide(); renderLines(); renderCard(); tick();
}
// Rumo do ônibus. O ângulo que a TransNit envia não bate com o movimento (medido em 30/12/2026),
// então vale primeiro o deslocamento observado; sem isso, o ângulo da TransOceânico ou o rumo do trajeto.
function heading(a, pos, line, old) {
  if (old && metres(old.pos, pos) > 40) return Geo.heading(old.pos, pos);
  if (!/transnit/i.test(a.consorcio) && Number.isFinite(a.angle)) return a.angle;
  if (old && old.angle !== null) return old.angle;
  const spots = a.sentido ? routes.filter(r => r.line === line && r.way === a.sentido).map(r => Geo.locate(r.path, pos, null)).filter(Boolean) : [];
  return spots.length ? spots.reduce((x, y) => y.d < x.d ? y : x).heading : null;
}
function destination(a) {     // "39A Terminal (Cafubá)" -> "Terminal (Cafubá)"
  const h = String(a.headsign ?? '').trim(); if (!h) return '';
  const first = h.split(' ')[0];
  const rest = h.length > first.length && /^(\d+\w?|OC\d\w?)$/i.test(first) ? h.slice(first.length + 1) : h;
  return rest === rest.toUpperCase() ? title(rest) : rest;
}
async function cached(key, url) {   // trajetos e pontos mudam pouco: guarda por 7 dias
  const old = store.get(key, null);
  if (old && Date.now() - old.at < 7 * 864e5) return old.data;
  try {
    const r = await fetch(url); if (!r.ok) throw Error('HTTP ' + r.status);
    const data = (await r.json()).features; if (!Array.isArray(data)) throw Error('resposta sem dados');
    store.set(key, { at: Date.now(), data }); return data;
  } catch (e) { if (old) return old.data; throw e; }
}
async function loadNetwork() {
  try {
    const [r, s] = await Promise.all([cached('routes', ROUTES), cached('stops', STOPS)]);
    routes = r.filter(f => f.geometry?.type === 'LineString').map(f => ({ line: lineKey(f.properties.tx_numerolinha), name: f.properties.tx_nomelinha, way: f.properties.tx_sentido, geometry: f.geometry, path: Geo.path(f.geometry.coordinates) }));
    stops = s.filter(f => f.geometry).map(f => ({ id: f.properties.tx_uuid, name: String(f.properties.tx_parada ?? 'Ponto de ônibus').replace(/\s*Niterói - .*$/i, ''), pos: f.geometry.coordinates }));
    for (const x of routes) lines.set(x.line, { key: x.line, name: x.name });
    renderLines(); drawRoutes(); renderCard();
  } catch (e) { console.error(e); toast('Não consegui carregar os trajetos. Os ônibus continuam funcionando.'); }
}

/* ---------- interface ---------- */
function tick() {
  if (tab === 'cam') { $('status').dataset.state = cams.length ? 'ok' : 'wait'; $('status').lastElementChild.textContent = cams.length ? `${cams.length} câmeras de trânsito` : 'Carregando câmeras…'; return; }
  const s = Math.round((Date.now() - lastUpdate) / 1000), old = lastUpdate && s > STALE_S, n = [...buses.values()].filter(visible).length;
  const ago = s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`;
  $('status').dataset.state = !lastUpdate ? 'wait' : old || !connected ? 'old' : 'ok';
  $('status').lastElementChild.textContent = !lastUpdate ? (connected ? 'Carregando ônibus…' : 'Conectando…') : old || !connected ? `Sem sinal novo há ${ago}` : `${n} ônibus · há ${ago}`;
}
setInterval(tick, 1000);
let toastTimer;
function toast(t) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000); }

const PIN = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg>';
const CAM = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M4 6h10a2 2 0 0 1 2 2v2.5l5-3.5v10l-5-3.5V16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"/></svg>';
const STAR = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/></svg>';
function running() { const n = {}; for (const b of buses.values()) n[b.line] = (n[b.line] || 0) + 1; return n; }
function renderLines() {
  if (tab === 'cam') return renderCams();
  const n = running(), q = plain($('search').value).trim();
  $('summary').textContent = !selected.length ? 'Todas as linhas' : selected.length === 1 ? `Linha ${selected[0]}` : `Linhas ${selected.join(', ')}`;
  const chips = [...favs, ...selected.filter(k => !favs.includes(k))];
  $('chips').innerHTML = (selected.length ? '<button class="chip" data-all>Ver todas</button>' : '') + chips.map(k =>
    `<button class="chip" data-line="${esc(k)}" aria-pressed="${selected.includes(k)}" style="--c:${lineColor(k) || OCE}">${esc(k)}<small>${n[k] || 0}</small></button>`).join('');
  $('chips').innerHTML += favStops.map(f => `<button class="chip stop" data-stop="${esc(f.id)}">${PIN}<span>${esc(f.name)}</span></button>`).join('');
  const list = [...lines.values()].filter(l => !q || plain(l.key).startsWith(q) || plain(l.name).includes(q))
    .sort((a, b) => favs.includes(b.key) - favs.includes(a.key) || byNumber(a.key, b.key));
  $('lines').innerHTML = list.map(l => { const on = selected.includes(l.key), fav = favs.includes(l.key); return `<li class="${on ? 'on' : ''}" style="--c:${lineColor(l.key) || OCE}">
    <button class="row" data-line="${esc(l.key)}" aria-pressed="${on}"><span class="num">${esc(l.key)}</span><div><strong>${esc(l.name)}</strong><small>${count(n[l.key] || 0)}</small></div></button>
    <button class="star" data-fav="${esc(l.key)}" aria-pressed="${fav}" aria-label="Favoritar linha ${esc(l.key)}">${STAR}</button></li>`; }).join('')
    || `<li class="empty">${lines.size ? 'Nenhuma linha encontrada. Tente o número ou um bairro.' : 'Carregando linhas…'}</li>`;
  sheetHeight();
}
function sheetHeight() { document.documentElement.style.setProperty('--sheet', $('sheet').classList.contains('open') ? '0px' : $('sheet').offsetHeight + 'px'); }

/* ---------- câmeras da NitTrans ---------- */
function camName(s) {
  return title(String(s ?? '').replace(/\s+/g, ' ').trim()).replace(/\b(D[aeo]s?|X)\b/g, w => w.toLowerCase())
    .replace(/^Rob /, 'Roberto ').replace(/\bLgo\b/, 'Largo').replace(/\bSent\. /, 'sentido ').replace(/Cisp \/ Cco Nittrans/, 'CISP / CCO NitTrans');
}
async function loadCams() {
  if (cams.length) return;
  try {
    cams = (await cached('cams', CAMS)).filter(f => f.geometry && /^\d+$/.test(f.properties.camera_code))
      .map(f => ({ id: f.properties.camera_code, name: camName(f.properties.camera_name), pos: f.geometry.coordinates })).sort((a, b) => a.name.localeCompare(b.name, 'pt'));
    drawCams(); renderLines(); tick();
  } catch (e) { console.error(e); toast('Não consegui carregar as câmeras. Tente de novo em instantes.'); }
}
function renderCams() {
  const q = plain($('search').value).trim(), at = me?.getLngLat().toArray();
  $('summary').textContent = 'Câmeras';
  $('chips').innerHTML = cams.filter(c => favCams.includes(c.id)).map(c => `<button class="chip stop" data-cam="${esc(c.id)}">${CAM}<span>${esc(c.name)}</span></button>`).join('');
  const list = cams.filter(c => plain(c.name).includes(q))
    .sort((a, b) => favCams.includes(b.id) - favCams.includes(a.id) || (at ? metres(at, a.pos) - metres(at, b.pos) : 0));
  $('lines').innerHTML = list.map(c => { const fav = favCams.includes(c.id), km = at && metres(at, c.pos) / 1000; return `<li>
    <button class="row" data-cam="${esc(c.id)}"><span class="num">${CAM}</span><div><strong>${esc(c.name)}</strong>${km ? `<small>a ${km.toFixed(1).replace('.', ',')} km de você</small>` : ''}</div></button>
    <button class="star" data-favcam="${esc(c.id)}" aria-pressed="${fav}" aria-label="Favoritar câmera ${esc(c.name)}">${STAR}</button></li>`; }).join('')
    || `<li class="empty">${cams.length ? 'Nenhuma câmera com esse nome.' : 'Carregando câmeras…'}</li>`;
  sheetHeight();
}
function favCam(id) { favCams = favCams.includes(id) ? favCams.filter(x => x !== id) : [...favCams, id]; store.set('favCams', favCams); renderLines(); }
function openCam(id) {
  const c = cams.find(x => x.id === id); if (!c) return;
  stopVideo(); picked = { cam: id }; openSheet(false);
  $('card').hidden = false;
  $('card').innerHTML = `<header><h2>${esc(c.name)}<small>Último minuto gravado, sem som</small></h2>
    <button class="star" data-favcamcard aria-pressed="${favCams.includes(id)}" aria-label="Favoritar esta câmera">${STAR}</button><button class="close" data-close aria-label="Fechar">×</button></header>
    <div class="video"><span>Carregando vídeo…</span><button data-full aria-label="Tela cheia" hidden>⛶</button></div>
    ${HEAVY_CAMS.includes(id) ? '<p>Vídeo pesado: pode passar de 10 MB por minuto.</p>' : ''}`;
  map.easeTo({ center: c.pos, zoom: Math.max(map.getZoom(), 14), offset: [0, -innerHeight * .2] });
  playCam(id, 1);
}
// Carrega o próximo minuto por trás e só troca quando ele começa a tocar.
function playCam(id, round) {
  const box = $('card').querySelector('.video'); if (picked?.cam !== id || !box) return;
  const v = document.createElement('video'), note = box.querySelector('span');
  v.muted = v.autoplay = v.playsInline = true; v.preload = 'auto'; v.src = CAM_VIDEO(id);
  box.querySelector('[data-more]')?.remove();
  const more = text => { if (picked?.cam === id && box.isConnected && !box.querySelector('[data-more]')) box.insertAdjacentHTML('beforeend', `<button class="chip" data-more="${esc(id)}">${text}</button>`); };
  v.onplaying = () => { note.hidden = true; for (const old of box.querySelectorAll('video')) if (old !== v) dropVideo(old); box.querySelector('[data-full]').hidden = false; };
  v.onended = () => { if (v.webkitDisplayingFullscreen) { v.currentTime = 0; v.play(); } else if (round >= CAM_ROUNDS || HEAVY_CAMS.includes(id)) more('Ver o minuto mais novo'); else playCam(id, round + 1); };
  v.onerror = () => { if (!v.isConnected) return; dropVideo(v); if (!box.querySelector('video')) { note.hidden = false; note.textContent = 'Esta câmera não está respondendo agora.'; } more('Tentar de novo'); };
  box.prepend(v); v.play().catch(() => { /* economia de bateria pode bloquear: o botão resolve */ if (v.isConnected && v.paused && !v.error && !v.ended) more('Tocar vídeo'); });
}
function dropVideo(v) { v.onerror = v.onended = v.onplaying = null; v.pause(); v.removeAttribute('src'); v.load(); v.remove(); }   // também cancela o download
function stopVideo() { $('card').querySelectorAll('video').forEach(dropVideo); }

function setTab(t) {
  if (t === tab) return openSheet(!$('sheet').classList.contains('open'));
  tab = t; stopVideo(); picked = null; $('search').value = '';
  $('search').placeholder = t === 'cam' ? 'Rua, praça ou bairro' : 'Número, bairro ou destino';
  $('search').setAttribute('aria-label', t === 'cam' ? 'Buscar câmera' : 'Buscar linha');
  $('sheet').setAttribute('aria-label', t === 'cam' ? 'Câmeras' : 'Linhas');
  document.body.dataset.tab = t;
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-pressed', b.dataset.tab === t);
  if (mapReady) showLayers();
  $('lines').scrollTop = 0; openSheet(false); renderCard(); tick();
  if (t === 'cam') loadCams();
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); });
function toggle(k) { selected = selected.includes(k) ? selected.filter(x => x !== k) : [...selected, k]; changed(); if (selected.includes(k)) fit(k); }
function changed() { store.set('selected', selected); renderLines(); drawRoutes(); drawBuses(); renderCard(); tick(); }
function fit(k) {
  const pts = [...routes.filter(r => r.line === k).flatMap(r => r.geometry.coordinates), ...[...buses.values()].filter(b => b.line === k).map(b => b.pos)];
  if (!pts.length) return;
  const box = pts.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
  map.fitBounds(box, { padding: { top: 80, left: 40, right: 40, bottom: Math.min($('sheet').offsetHeight + 30, innerHeight * .6) }, maxZoom: 15 });
}
function openStop(id) {
  const s = stops.find(x => x.id === id); if (!s) return toast('Este ponto não está mais na lista da Prefeitura.');
  picked = { stop: id }; openSheet(false); renderCard();
  map.easeTo({ center: s.pos, zoom: 15.5, offset: [0, -innerHeight * .2] });
}
function favStop(s) { favStops = favStops.some(f => f.id === s.id) ? favStops.filter(f => f.id !== s.id) : [...favStops, { id: s.id, name: s.name }]; store.set('favStops', favStops); renderLines(); }
function fav(k) { favs = favs.includes(k) ? favs.filter(x => x !== k) : [...favs, k]; store.set('favs', favs); renderLines(); }
function openSheet(open) { $('sheet').classList.toggle('open', open); $('handle').setAttribute('aria-expanded', open); $('toggleLabel').textContent = open ? 'Ver mapa' : tab === 'cam' ? 'Ver lista' : 'Escolher linhas'; renderLines(); }

$('sheet').addEventListener('click', e => {
  const t = e.target.closest('[data-line],[data-fav],[data-all],[data-stop],[data-cam],[data-favcam]'); if (!t) return;
  if (t.dataset.cam) return openCam(t.dataset.cam);
  if (t.dataset.favcam) return favCam(t.dataset.favcam);
  if (t.dataset.stop) return openStop(t.dataset.stop);
  if (t.dataset.fav) fav(t.dataset.fav); else if (t.dataset.line) toggle(t.dataset.line); else { selected = []; changed(); }
});
$('search').addEventListener('input', renderLines);
let y0 = null, swiped = false;
$('handle').addEventListener('pointerdown', e => { y0 = e.clientY; swiped = false; $('handle').setPointerCapture(e.pointerId); });
$('handle').addEventListener('pointerup', e => { const d = e.clientY - y0; if (Math.abs(d) > 24) { swiped = true; openSheet(d < 0); } });
$('handle').addEventListener('click', () => { if (!swiped) openSheet(!$('sheet').classList.contains('open')); swiped = false; });

function renderCard() {
  if (picked?.cam) return;                   // o cartão da câmera cuida de si: redesenhar cortaria o vídeo
  const b = picked?.bus && buses.get(picked.bus), s = picked?.stop && stops.find(x => x.id === picked.stop);
  if (picked?.bus && !b) picked = null;      // saiu de circulação
  $('card').hidden = !b && !s;
  if (b) {
    const min = stillMin(b);
    $('card').innerHTML = `<header style="--c:${busColor(b)}"><span class="num">${esc(b.line)}</span><h2>${b.dest ? 'Para ' + esc(b.dest) : esc(lines.get(b.line)?.name ?? 'Linha não informada')}<small>${esc(b.dest ? lines.get(b.line)?.name : 'Sentido não informado')}</small></h2><button class="close" data-close aria-label="Fechar">×</button></header>
      ${min >= 2 ? `<p>Não sai do lugar há ${min} min. Pode estar no ponto final ou com o GPS parado.</p>` : ''}${b.jam ? '<p>Trecho com engarrafamento.</p>' : ''}
      <div class="acts" ${b.line === '?' ? 'hidden' : ''}><button class="chip" data-only="${esc(b.line)}">Ver só a linha ${esc(b.line)}</button><button class="chip" data-cardfav="${esc(b.line)}">${favs.includes(b.line) ? 'Tirar dos favoritos' : 'Favoritar linha'}</button></div>`;
  } else if (s) {
    const { next, parked } = arrivals(s), on = favStops.some(f => f.id === s.id), scroll = $('card').querySelector('.next')?.scrollTop || 0;
    $('card').innerHTML = `<header><h2>${esc(s.name)}<small>Previsão pelo trajeto, sem contar o trânsito</small></h2>
      <button class="star" data-favstop aria-pressed="${on}" aria-label="Favoritar este ponto">${STAR}</button><button class="close" data-close aria-label="Fechar">×</button></header>
      ${next.length ? `<ul class="next">${next.map(({ bus: b, left }) => `<li><button data-bus="${esc(b.id)}" style="--c:${busColor(b)}"><span class="num">${esc(b.line)}</span><div><strong>${b.dest ? 'Para ' + esc(b.dest) : esc(lines.get(b.line)?.name)}</strong><small>${stillMin(b) >= 3 ? `parado há ${stillMin(b)} min` : left < 150 ? 'a menos de 150 m' : `a ${(left / 1000).toFixed(1).replace('.', ',')} km`}</small></div><b>${eta(left)}</b></button></li>`).join('')}</ul>`
        : `<p>${lastUpdate && routes.length ? 'Nenhum ônibus a caminho deste ponto agora.' : 'Carregando ônibus…'}</p>`}
      ${parked ? `<p>${parked === 1 ? 'Mais 1 ônibus parado' : `Mais ${parked} ônibus parados`} no ponto inicial, sem previsão de saída.</p>` : ''}
      ${stopLines(s).length ? `<p>Linhas que passam aqui: ${esc(stopLines(s).join(', '))}</p>` : ''}`;
    if ($('card').querySelector('.next')) $('card').querySelector('.next').scrollTop = scroll;
  }
}
$('card').addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.more) return playCam(t.dataset.more, 1);
  if ('full' in t.dataset) { const box = t.parentElement, v = box.querySelector('video'); if (document.fullscreenElement) document.exitFullscreen(); else if (box.requestFullscreen) box.requestFullscreen(); else v?.webkitEnterFullscreen?.(); return; }
  if ('favcamcard' in t.dataset) { favCam(picked.cam); return t.setAttribute('aria-pressed', favCams.includes(picked.cam)); }
  stopVideo();
  if (t.dataset.cardfav) { fav(t.dataset.cardfav); return renderCard(); }
  if ('favstop' in t.dataset) { favStop(stops.find(x => x.id === picked.stop)); return renderCard(); }
  if (t.dataset.bus) { const b = buses.get(t.dataset.bus); if (!b) return; if (!visible(b)) { selected = []; changed(); } picked = { bus: b.id }; map.easeTo({ center: b.pos, zoom: 15 }); return renderCard(); }
  picked = null;
  if (t.dataset.only) { selected = [t.dataset.only]; changed(); fit(t.dataset.only); } else renderCard();
});
map.on('click', e => {
  if (!mapReady) return;
  const { x, y } = e.point;
  if (tab === 'cam') {
    const c = map.queryRenderedFeatures([[x - 14, y - 14], [x + 14, y + 14]], { layers: ['cams'] })[0];
    if (c) return openCam(c.properties.id);
    stopVideo(); picked = null; openSheet(false); return renderCard();
  }
  const box = [[x - 14, y - 14], [x + 14, y + 14]];
  const hit = map.queryRenderedFeatures(box, { layers: ['labels', 'stops'] });
  const f = hit.find(h => h.layer.id === 'labels') || hit[0];
  picked = !f ? null : f.layer.id === 'labels' ? { bus: f.properties.id } : { stop: f.properties.id };
  if ($('sheet').classList.contains('open')) openSheet(false);
  renderCard();
});

let me;
$('locate').addEventListener('click', () => {
  if (!isSecureContext) return toast('A localização só funciona com o app publicado em HTTPS.');
  navigator.geolocation.getCurrentPosition(p => {
    const at = [p.coords.longitude, p.coords.latitude];
    if (!me) { const el = document.createElement('div'); el.className = 'me'; me = new maplibregl.Marker({ element: el }).setLngLat(at).addTo(map); } else me.setLngLat(at);
    map.easeTo({ center: at, zoom: tab === 'cam' ? 14 : 15 }); renderLines();
  }, () => toast('Não consegui sua localização. Confira a permissão do navegador.'), { enableHighAccuracy: true, timeout: 10000 });
});

// Celular corta a conexão em segundo plano: ao voltar, reconecta na hora.
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastUpdate > 40000) connect(); });
renderLines(); loadNetwork(); connect();
