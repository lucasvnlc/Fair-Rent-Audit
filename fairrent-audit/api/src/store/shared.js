import { haversineKm, median, round } from '../lib/geo.js';

/** Resumo enxuto da auditoria usado nas listagens/cards (o detalhe completo vem em /properties/:id). */
export function compactAudit(res, analisadoEm) {
  if (!res) return null;
  const drivers = [...(res.shap_explanations || [])]
    .sort((a, b) => Math.abs(b.impact_value) - Math.abs(a.impact_value))
    .slice(0, 3)
    .map(({ feature, label, impact_pct, direction, value_label }) => ({ feature, label, impact_pct, direction, value_label }));
  return {
    status: res.status,
    anomaly_percentage: res.anomaly_percentage,
    score_opportunity: res.score_opportunity,
    estimated_fair_price: res.estimated_fair_price,
    price_per_m2_actual: res.price_per_m2_actual,
    price_per_m2_estimated: res.price_per_m2_estimated,
    residual_normalized: res.residual_normalized,
    severity: res.severity,
    fair_price_interval: res.fair_price_interval,
    top_drivers: drivers,
    model_version: res.model?.version,
    analisado_em: analisadoEm ? new Date(analisadoEm).toISOString() : null,
  };
}

const num = (v) => (v == null ? v : Number(v));

/** Linha interna (colunas do imóvel + bairro + resultado) → JSON público. */
export function propertyView(row, { full = false } = {}) {
  const out = {
    id: row.id,
    titulo: row.titulo,
    finalidade: row.finalidade,
    tipo_imovel: row.tipo_imovel,
    bairro: { slug: row.bairro_slug, nome: row.bairro_nome },
    endereco: row.endereco,
    latitude: num(row.latitude),
    longitude: num(row.longitude),
    area_util: num(row.area_util),
    quartos: num(row.quartos),
    suites: num(row.suites),
    banheiros: num(row.banheiros),
    vagas_garagem: num(row.vagas_garagem),
    andar: num(row.andar),
    tem_elevador: row.tem_elevador,
    idade_predio: num(row.idade_predio),
    taxa_condominio: num(row.taxa_condominio),
    preco_anunciado: num(row.preco_anunciado),
    url_anuncio: row.url_anuncio,
    anunciado_em: row.anunciado_em ? String(row.anunciado_em instanceof Date ? row.anunciado_em.toISOString() : row.anunciado_em).slice(0, 10) : null,
    audit: compactAudit(row.resultado, row.analisado_em),
  };
  if (full) out.audit_full = row.resultado || null;
  return out;
}

export function summarize(statusRows) {
  // statusRows: [{status, n, avg_anomaly}] — status null = sem análise
  const s = { total: 0, subavaliado: 0, preco_justo: 0, superavaliado: 0, sem_analise: 0, desconto_medio_oportunidades_pct: null };
  for (const r of statusRows) {
    const n = Number(r.n);
    s.total += n;
    if (r.status === 'SUBAVALIADO') {
      s.subavaliado = n;
      s.desconto_medio_oportunidades_pct = r.avg_anomaly == null ? null : round(Number(r.avg_anomaly), 1);
    } else if (r.status === 'PRECO_JUSTO') s.preco_justo = n;
    else if (r.status === 'SUPERAVALIADO') s.superavaliado = n;
    else s.sem_analise += n;
  }
  return s;
}

export function nearestBairro(bairros, lat, lon) {
  let best = null;
  let bd = Infinity;
  for (const b of bairros) {
    const d = haversineKm(lat, lon, b.latitude, b.longitude);
    if (d < bd) [best, bd] = [b, d];
  }
  return best;
}

/** Agrega linhas de bairros_metricas em {venda:{...}, aluguel:{...}} por bairro. */
export function buildMetricas(rows) {
  const by = {};
  for (const r of rows) {
    const k = `${r.bairro_slug}|${r.finalidade}`;
    (by[k] ||= []).push({
      referencia: String(r.referencia instanceof Date ? r.referencia.toISOString() : r.referencia).slice(0, 10),
      preco_m2_medio: Number(r.preco_m2_medio),
      condominio_m2_medio: r.condominio_m2_medio == null ? null : Number(r.condominio_m2_medio),
      n_anuncios: Number(r.n_anuncios),
    });
  }
  const out = {};
  for (const [k, serie] of Object.entries(by)) {
    const [slug, fin] = k.split('|');
    serie.sort((a, b) => a.referencia.localeCompare(b.referencia));
    const last = serie[serie.length - 1];
    const first = serie[0];
    (out[slug] ||= {})[fin] = {
      referencia: last.referencia,
      preco_m2_medio: last.preco_m2_medio,
      condominio_m2_medio: last.condominio_m2_medio,
      n_anuncios: last.n_anuncios,
      variacao_periodo_pct: first.preco_m2_medio ? round((last.preco_m2_medio / first.preco_m2_medio - 1) * 100, 1) : null,
      serie: serie.map(({ referencia, preco_m2_medio }) => ({ referencia, preco_m2_medio })),
    };
  }
  return out;
}

export { median, haversineKm };
