// Mapa Leaflet: calor do m² (uma amostra por célula de ~400 m vinda do PostGIS, para a intensidade não
// depender de quantos anúncios existem ali) + um ponto por imóvel colorido pelo veredito.
// O leaflet-src.js (UMD) vem primeiro porque o plugin leaflet.heat procura o global `L` ao carregar.
import L from 'leaflet/dist/leaflet-src.js';
import 'leaflet.heat';
import { $, esc } from './dom.js';
import { STATUS, brl, brlCompact } from './format.js';
import { badgeHtml } from './results.js';
import { cssVar } from './theme.js';

const SAO_PAULO = [-23.5505, -46.6333];
// Rampa sequencial de um único matiz (violeta), distinta das cores de status e das do SHAP.
const RAMP = { 0.2: '#c4b5fd', 0.45: '#8b5cf6', 0.7: '#6d28d9', 1: '#3b0764' };
const STATUS_VAR = { SUBAVALIADO: '--good', PRECO_JUSTO: '--fair', SUPERAVALIADO: '--crit' };

let map;
let heat;
let onOpen = () => {};
let mode = 'estimated'; // 'estimated' | 'actual'
let data = { points: [], cells: [], neighborhoods: [] };
const markers = new Map();
let markerLayer;
let labelLayer;

export function initMap(el, { tiles, open }) {
  onOpen = open;
  // Zoom no canto superior direito: o canto superior esquerdo é do seletor "valor justo / preço pedido".
  map = L.map(el, { preferCanvas: true, zoomControl: false, minZoom: 9 }).setView(SAO_PAULO, 11);
  L.control.zoom({ position: 'topright', zoomInTitle: 'Aproximar', zoomOutTitle: 'Afastar' }).addTo(map);
  L.tileLayer(tiles.url, { attribution: tiles.attribution, maxZoom: 19 }).addTo(map);
  heat = L.heatLayer([], { radius: 34, blur: 26, maxZoom: 15, minOpacity: 0.28, max: 1, gradient: RAMP }).addTo(map);
  labelLayer = L.layerGroup().addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  return map;
}

export const invalidateMap = () => map?.invalidateSize();

export function setMode(m) {
  mode = m;
  drawHeat();
  drawLegend();
}

export function updateMap({ points, cells, neighborhoods, fit = true }) {
  data = { points, cells, neighborhoods };
  drawHeat();
  drawMarkers();
  drawLabels();
  drawLegend();
  if (fit) fitToPoints();
}

/** Tema mudou: cores de pontos e rótulos vêm de variáveis CSS, então redesenha. */
export function repaintMap() {
  drawMarkers();
  drawLegend();
}

export function highlight(id, on) {
  const m = markers.get(id);
  if (!m) return;
  m.setStyle(on ? { radius: 9, weight: 3 } : { radius: 5, weight: 2 });
  if (on) m.bringToFront();
}

// ------------------------------------------------------------------ calor
const valueOf = (r) => (mode === 'estimated' ? r.avg_price_per_m2_estimated ?? r.price_per_m2_estimated : r.avg_price_per_m2_actual ?? r.price_per_m2_actual);

function heatSource() {
  // Sem células (poucos anúncios no filtro), cai para os próprios imóveis.
  const src = data.cells.length ? data.cells : data.points;
  return src.map((r) => ({ lat: r.latitude ?? r.lat, lng: r.longitude ?? r.lng, v: valueOf(r) })).filter((r) => r.v > 0);
}

function scale(values) {
  const s = [...values].sort((a, b) => a - b);
  const at = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return s.length ? { lo: at(0.05), hi: at(0.95) } : { lo: 0, hi: 1 };
}

function drawHeat() {
  const src = heatSource();
  const { lo, hi } = scale(src.map((r) => r.v));
  const span = hi - lo || 1;
  // 0,15–1: mesmo o ponto mais barato aparece; sem isso o p05 sumiria do mapa.
  heat.setLatLngs(src.map((r) => [r.lat, r.lng, 0.15 + 0.85 * Math.max(0, Math.min(1, (r.v - lo) / span))]));
}

// ------------------------------------------------------------------ pontos e rótulos
function popupHtml(p) {
  return `<div class="pop">
    <h4>${esc(p.neighborhood)}</h4>
    <div>${badgeHtml(p.status, p.anomaly_percentage)}</div>
    <div>Anunciado ${brl(p.price_per_m2_actual)}/m²<br>Estimado ${brl(p.price_per_m2_estimated)}/m²</div>
    <button type="button" class="btn btn-sm btn-primary" data-open="${esc(p.property_id)}">Ver explicação</button>
  </div>`;
}

function drawMarkers() {
  markerLayer.clearLayers();
  markers.clear();
  const ring = cssVar('--surface');
  for (const p of data.points) {
    const m = L.circleMarker([p.lat, p.lng], {
      radius: 5, weight: 2, color: ring, fillColor: cssVar(STATUS_VAR[p.status] ?? '--fair'), fillOpacity: 0.95,
    });
    m.on('click', () => L.popup({ closeButton: true, offset: [0, -2] }).setLatLng([p.lat, p.lng]).setContent(popupHtml(p)).openOn(map));
    m.addTo(markerLayer);
    markers.set(p.property_id, m);
  }
}

function drawLabels() {
  labelLayer.clearLayers();
  for (const n of data.neighborhoods) {
    L.marker([n.latitude, n.longitude], {
      interactive: false, keyboard: false,
      icon: L.divIcon({
        className: 'bairro-label', iconSize: [0, 0],
        html: `<span>${esc(n.neighborhood)}<small>${brlCompact(n.avg_price_per_m2)}/m²</small></span>`,
      }),
    }).addTo(labelLayer);
  }
}

function fitToPoints() {
  if (!data.points.length) return;
  const b = L.latLngBounds(data.points.map((p) => [p.lat, p.lng]));
  if (b.getNorthEast().equals(b.getSouthWest())) map.setView(b.getCenter(), 15, { animate: false });
  else map.fitBounds(b, { padding: [36, 36], maxZoom: 15, animate: false });
}

// ------------------------------------------------------------------ legenda
function drawLegend() {
  const { lo, hi } = scale(heatSource().map((r) => r.v));
  const ramp = `linear-gradient(90deg, ${Object.values(RAMP).join(', ')})`;
  const title = mode === 'estimated' ? 'Valor justo por m² (IA)' : 'Preço pedido por m²';
  const dots = Object.entries(STATUS).map(([k, s]) => `<span class="${s.cls}"><i></i>${s.label}</span>`).join('');
  $('#map-legend').innerHTML = `
    <div><b>${title}</b>${data.cells.length ? ', média por célula de 400 m' : ''}</div>
    <div class="ramp" style="background:${ramp}"></div>
    <div class="ramp-lbl"><span>${brlCompact(lo)}/m²</span><span>${brlCompact(hi)}/m²</span></div>
    <div class="dots" aria-label="Cor dos pontos">${dots}</div>`;
}

export function wireMapPopups(rootEl) {
  rootEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]');
    if (b) onOpen(b.dataset.open);
  });
}
