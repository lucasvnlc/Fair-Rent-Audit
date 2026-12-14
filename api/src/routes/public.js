import { Router } from 'express';
import { config } from '../config.js';
import { notFound, wrap } from '../lib/errors.js';
import { parseFilters, parsePage } from '../lib/filters.js';
import { toHeatCells, toMapPoint, toProperty } from '../lib/serialize.js';
import { finalidadeQuery, normalizeFilters, parse, propertyIdParam, resolveBairroSlug, urlQuery } from '../lib/validate.js';
import { auditProperties } from '../services/audit.js';

const MAP_LIMIT = 3000;

export function publicRouter(deps) {
  const { store, engine } = deps;
  const r = Router();

  // O resumo do modelo só muda ao retreinar: 60 s de cache poupam o motor.
  let cache = { at: 0, value: null };
  async function modelSummary() {
    if (cache.value && Date.now() - cache.at < 60_000) return cache.value;
    const [health, info] = await Promise.all([engine.health(), engine.info()]);
    const models = {};
    for (const [fin, m] of Object.entries(info)) {
      models[fin] = {
        version: m.version,
        trained_at: m.trained_at,
        typical_error_pct: Number(((Math.exp(m.sigma) - 1) * 100).toFixed(1)),
        mape_pct: m.metrics?.mape_pct ?? null,
        r2_log: m.metrics?.r2_log ?? null,
        n_train: m.n_train,
        synthetic_data: m.data_source === 'synthetic',
      };
    }
    cache = { at: Date.now(), value: { threshold_pct: health.threshold_pct ?? 10, models } };
    return cache.value;
  }

  r.get('/health', wrap(async (_req, res) => {
    const [db, eng] = await Promise.allSettled([store.ping(), engine.health()]);
    const counts = db.status === 'fulfilled' ? await store.counts().catch(() => null) : null;
    const ok = db.status === 'fulfilled' && eng.status === 'fulfilled' && eng.value.status === 'ok';
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      store: store.kind,
      database: db.status === 'fulfilled',
      engine: eng.status === 'fulfilled' ? eng.value.status : false,
      properties: counts ? { total: counts.total, audited: counts.audited } : null,
    });
  }));

  r.get('/config', wrap(async (_req, res) => {
    let model = null;
    try {
      model = await modelSummary();
    } catch {
      /* motor fora do ar: a interface ainda abre, só sem o resumo do modelo */
    }
    res.json({
      tiles: { url: config.tileUrl, attribution: config.tileAttribution },
      threshold_pct: model?.threshold_pct ?? 10,
      models: model?.models ?? null,
    });
  }));

  r.get('/neighborhoods', wrap(async (req, res) => {
    const { finalidade } = parse(finalidadeQuery, req.query);
    const items = (await store.listBairros()).map((b) => {
      const m = b.metricas?.[finalidade];
      return {
        neighborhood: b.nome,
        slug: b.slug,
        latitude: b.latitude,
        longitude: b.longitude,
        avg_price_per_m2: m?.preco_m2_medio ?? null,
        reference_listings: m?.n_anuncios ?? 0,
        variation_pct: m?.variacao_periodo_pct ?? null,
      };
    });
    res.json({ items });
  }));

  r.get('/neighborhoods/:slug/history', wrap(async (req, res) => {
    const { finalidade } = parse(finalidadeQuery, req.query);
    const slug = await resolveBairroSlug(store, req.params.slug);
    const m = await store.getBairroMetricas(slug, finalidade);
    if (!m) throw notFound('Sem série histórica para este bairro');
    res.json({ neighborhood: (await store.getBairro(slug)).nome, finalidade, ...m });
  }));

  r.get('/properties', wrap(async (req, res) => {
    const f = await normalizeFilters(store, parseFilters(req.query));
    const { page, limit } = parsePage(req.query);
    const { rows, total, summary } = await store.searchProperties(f, { page, limit });
    res.json({
      items: rows.filter((p) => p.audit).map((p) => toProperty(p)),
      total,
      page,
      limit,
      summary: { undervalued: summary.subavaliado, fair: summary.preco_justo, overvalued: summary.superavaliado, unaudited: summary.sem_analise },
    });
  }));

  // Procura um anúncio já cadastrado pelo link. Não buscamos o link na internet (nada de scraping).
  r.get('/properties/by-url', wrap(async (req, res) => {
    const { url } = parse(urlQuery, req.query);
    const p = await store.findPropertyByUrl(url);
    if (!p) throw notFound('Esse link não está na nossa base. Informe os dados do anúncio para auditá-lo.', 'LISTING_NOT_FOUND');
    res.json(toProperty(p, { detail: true }));
  }));

  r.get('/properties/:id', wrap(async (req, res) => {
    const id = parse(propertyIdParam, req.params.id);
    let p = await store.getProperty(id);
    if (!p) throw notFound('Imóvel não encontrado');
    if (!p.audit_full) {
      await auditProperties(deps, [p]);
      p = await store.getProperty(id);
    }
    res.json(toProperty(p, { detail: true }));
  }));

  r.get('/heatmap', wrap(async (req, res) => {
    const f = await normalizeFilters(store, parseFilters(req.query));
    const rows = (await store.mapPoints(f, { limit: MAP_LIMIT })).filter((x) => x.status);
    const points = rows.map(toMapPoint);
    res.json({ points, cells: toHeatCells(points), count: points.length, truncated: rows.length >= MAP_LIMIT });
  }));

  // Micro-regiões por densidade (DBSCAN no PostGIS; no modo memória, aproximadas por grade).
  r.get('/micro-regions', wrap(async (req, res) => {
    const { finalidade } = parse(finalidadeQuery, req.query);
    const eps = Math.min(2000, Math.max(100, Number(req.query.eps_m) || 400));
    const minPts = Math.min(50, Math.max(2, Number(req.query.min_pts) || 5));
    const rows = await store.microRegions(finalidade, { epsM: eps, minPts });
    res.json({
      eps_m: eps,
      items: rows.map((c) => ({
        cluster_id: c.cluster_id,
        neighborhood: c.bairro_dominante,
        latitude: c.centro_lat,
        longitude: c.centro_lon,
        listings: Number(c.n_imoveis),
        avg_price_per_m2: Number(c.preco_m2_medio),
      })),
    });
  }));

  return r;
}
