// Linhas internas (store) / respostas do motor  ->  JSON público da API.
// Este é o contrato que o frontend consome; o contrato de /audit-property é o do enunciado do produto.

const interval = (a) => (a?.fair_price_interval ? [a.fair_price_interval.low, a.fair_price_interval.high] : null);

/** Item de lista/mapa. `p` vem de propertyView (store/shared.js). Detalhe inclui a auditoria completa do motor. */
export function toProperty(p, { detail = false } = {}) {
  const a = p.audit;
  const out = {
    property_id: p.id,
    titulo: p.titulo,
    finalidade: p.finalidade,
    tipo: p.tipo_imovel,
    neighborhood: p.bairro.nome,
    neighborhood_slug: p.bairro.slug,
    endereco: p.endereco,
    url_anuncio: p.url_anuncio,
    anunciado_em: p.anunciado_em,
    asking_price: p.preco_anunciado,
    attributes: {
      area_util: p.area_util,
      quartos: p.quartos,
      suites: p.suites,
      banheiros: p.banheiros,
      vagas_garagem: p.vagas_garagem,
      andar: p.andar,
      tem_elevador: p.tem_elevador,
      taxa_condominio: p.taxa_condominio,
      idade_predio: p.idade_predio,
    },
    location: { latitude: p.latitude, longitude: p.longitude },
    // auditoria (resumo)
    status: a?.status ?? null,
    anomaly_percentage: a?.anomaly_percentage ?? null,
    score_opportunity: a?.score_opportunity ?? null,
    estimated_fair_price: a?.estimated_fair_price ?? null,
    fair_price_interval_80: interval(a),
    price_per_m2_actual: a?.price_per_m2_actual ?? null,
    price_per_m2_estimated: a?.price_per_m2_estimated ?? null,
    normalized_residual: a?.residual_normalized ?? null,
    significance: a?.severity ?? null,
    top_drivers: a?.top_drivers ?? [],
    model_version: a?.model_version ?? null,
    analyzed_at: a?.analisado_em ?? null,
  };
  if (detail) out.audit = p.audit_full ?? null; // JSON completo do motor: SHAP, texto, baseline, avisos…
  return out;
}

/** Ponto do mapa (linha de store.mapPoints). */
export const toMapPoint = (r) => ({
  property_id: r.id,
  neighborhood: r.bairro,
  lat: r.lat,
  lng: r.lon,
  status: r.status,
  price_per_m2_actual: r.m2_real,
  price_per_m2_estimated: r.m2_est,
  anomaly_percentage: r.anomaly,
  score_opportunity: r.score,
});

/**
 * Agrega pontos em células de ~`cellM` metros: uma amostra por célula (média), para que a intensidade
 * do mapa de calor represente o nível de preço do lugar, e não quantos anúncios existem ali.
 */
export function toHeatCells(points, cellM = 400) {
  const step = cellM / 111_320;
  const cells = new Map();
  for (const p of points) {
    if (!(p.price_per_m2_estimated > 0)) continue;
    const key = `${Math.floor(p.lat / step)}:${Math.floor(p.lng / step)}`;
    const c = cells.get(key) || cells.set(key, { n: 0, lat: 0, lng: 0, est: 0, act: 0 }).get(key);
    c.n += 1;
    c.lat += p.lat;
    c.lng += p.lng;
    c.est += p.price_per_m2_estimated;
    c.act += p.price_per_m2_actual;
  }
  return [...cells.values()].map((c) => ({
    latitude: c.lat / c.n,
    longitude: c.lng / c.n,
    listings: c.n,
    avg_price_per_m2_estimated: Math.round((c.est / c.n) * 100) / 100,
    avg_price_per_m2_actual: Math.round((c.act / c.n) * 100) / 100,
  }));
}

export const toUser = (u) => ({ id: u.id, name: u.nome, email: u.email, role: u.papel });

/** Consulta salva + estado do alerta. `nameOf(slug)` converte slug de bairro em nome (o frontend usa o nome). */
export function toSavedQuery(c, { alert, unread = 0, nameOf = (s) => s } = {}) {
  const { lon, bairro, ...rest } = c.filtros || {};
  const filters = { ...rest };
  if (bairro) filters.bairro = nameOf(bairro);
  if (lon !== undefined) filters.lng = lon; // o frontend usa `lng`
  return {
    id: c.id,
    name: c.nome,
    filters,
    alert_enabled: Boolean(alert?.ativo),
    alert_min_discount_pct: alert ? Number(alert.desconto_min_pct) : null,
    created_at: c.criado_em,
    last_check_at: alert?.ultima_verificacao ?? null,
    unread_alerts: unread,
  };
}

export const toAlertEvent = (e, { consultaId = null, consultaNome = null } = {}) => ({
  id: e.id,
  read: e.visto,
  created_at: e.criado_em,
  query: { id: consultaId, name: consultaNome },
  property: {
    property_id: e.imovel_id,
    titulo: e.titulo,
    neighborhood: e.bairro,
    finalidade: e.finalidade,
    asking_price: e.preco_anunciado,
    anomaly_percentage: Number(e.anomalia_pct),
  },
});
