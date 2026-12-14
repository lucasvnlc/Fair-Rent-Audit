// Estado único da tela + barramento de eventos mínimo.

export const state = {
  fin: 'venda',
  tipo: '',
  bairro: '',
  raio: 0, // km; 0 = só o bairro
  amin: '',
  amax: '',
  quartos: '',
  vagas: '',
  status: new Set(),
  sort: 'oportunidade',

  page: 1,
  items: [],
  total: 0,
  summary: null,

  config: null,
  neighborhoods: [],
  user: null,
  unread: 0,
};

const handlers = new Map();
export const on = (evt, fn) => {
  if (!handlers.has(evt)) handlers.set(evt, new Set());
  handlers.get(evt).add(fn);
};
export const emit = (evt, payload) => handlers.get(evt)?.forEach((fn) => fn(payload));

export const neighborhoodByName = (name) => state.neighborhoods.find((n) => n.neighborhood === name);

/**
 * Estado da tela -> parâmetros da API. Com raio > 0 a busca vira "a até X km do centro do bairro"
 * (o filtro por bairro sai, senão o raio não ampliaria nada).
 */
export function apiFilters({ withStatus = true } = {}) {
  const s = state;
  const f = { finalidade: s.fin };
  if (s.tipo) f.tipo = s.tipo;
  const n = s.bairro ? neighborhoodByName(s.bairro) : null;
  if (n && s.raio > 0) {
    f.lat = n.latitude;
    f.lng = n.longitude;
    f.raio_km = s.raio;
  } else if (s.bairro) {
    f.bairro = s.bairro;
  }
  if (s.amin !== '') f.area_min = Number(s.amin);
  if (s.amax !== '') f.area_max = Number(s.amax);
  if (s.quartos) f.quartos_min = Number(s.quartos);
  if (s.vagas) f.vagas_min = Number(s.vagas);
  if (withStatus && s.status.size > 0 && s.status.size < 3) f.status = [...s.status];
  return f;
}

/** Aplica filtros salvos (formato da API) de volta ao estado da tela. */
export function applyApiFilters(f = {}) {
  const s = state;
  s.fin = f.finalidade ?? 'venda';
  s.tipo = f.tipo ?? '';
  s.amin = f.area_min ?? '';
  s.amax = f.area_max ?? '';
  s.quartos = f.quartos_min ? String(f.quartos_min) : '';
  s.vagas = f.vagas_min ? String(f.vagas_min) : '';
  s.status = new Set(f.status ?? []);
  s.bairro = f.bairro ?? '';
  s.raio = 0;
  if (f.lat !== undefined && f.lng !== undefined && f.raio_km) {
    const n = s.neighborhoods.find((x) => Math.abs(x.latitude - f.lat) < 1e-4 && Math.abs(x.longitude - f.lng) < 1e-4);
    if (n) {
      s.bairro = n.neighborhood;
      s.raio = f.raio_km;
    }
  }
}

/** Texto curto para listar uma busca salva. */
export function describeFilters(f = {}) {
  const parts = [f.finalidade === 'aluguel' ? 'Aluguel' : 'Venda'];
  if (f.tipo) parts.push(f.tipo === 'casa' ? 'Casa' : 'Apartamento');
  if (f.bairro) parts.push(f.bairro);
  else if (f.raio_km) {
    const n = state.neighborhoods.find((x) => Math.abs(x.latitude - f.lat) < 1e-4 && Math.abs(x.longitude - f.lng) < 1e-4);
    parts.push(`${f.raio_km} km de ${n ? n.neighborhood : 'um ponto'}`);
  }
  if (f.area_min || f.area_max) parts.push(`${f.area_min ?? 0}–${f.area_max ?? '∞'} m²`);
  if (f.quartos_min) parts.push(`${f.quartos_min}+ quartos`);
  if (f.vagas_min) parts.push(`${f.vagas_min}+ vagas`);
  return parts.join(' · ');
}
