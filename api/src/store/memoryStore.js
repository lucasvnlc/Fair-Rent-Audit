import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { badRequest, conflict } from '../lib/errors.js';
import { haversineKm, median, round } from '../lib/geo.js';
import { buildMetricas, nearestBairro, propertyView, summarize } from './shared.js';

const SORTS = {
  oportunidade: (a, b) => (b.resultado?.score_opportunity ?? -1) - (a.resultado?.score_opportunity ?? -1) || a.id.localeCompare(b.id),
  desconto: (a, b) => (a.resultado?.anomaly_percentage ?? Infinity) - (b.resultado?.anomaly_percentage ?? Infinity),
  sobrepreco: (a, b) => (b.resultado?.anomaly_percentage ?? -Infinity) - (a.resultado?.anomaly_percentage ?? -Infinity),
  preco_asc: (a, b) => a.preco_anunciado - b.preco_anunciado,
  preco_desc: (a, b) => b.preco_anunciado - a.preco_anunciado,
  m2_asc: (a, b) => a.preco_anunciado / a.area_util - b.preco_anunciado / b.area_util || a.id.localeCompare(b.id),
  area_desc: (a, b) => b.area_util - a.area_util,
  recentes: (a, b) => String(b.anunciado_em).localeCompare(String(a.anunciado_em)) || a.id.localeCompare(b.id),
};

/**
 * Store em memória: lê db/seed/*.json. Mesma interface do PgStore (ver store/index.js).
 * Usuários, consultas e alertas vivem só enquanto o processo roda.
 */
export class MemoryStore {
  kind = 'memory';

  constructor({ seedDir }) {
    this.seedDir = seedDir;
    this.props = new Map(); // id -> linha interna
    this.audits = new Map(); // id -> { resultado, analisado_em }
    this.bairros = [];
    this.metricasRows = [];
    this.users = new Map();
    this.saved = new Map();
    this.alerts = new Map();
    this.events = [];
  }

  async init() {
    const read = async (f) => JSON.parse(await fs.readFile(path.join(this.seedDir, f), 'utf-8'));
    this.bairros = (await read('bairros.json')).map((b, i) => ({ id: i + 1, ...b }));
    const bySlug = new Map(this.bairros.map((b) => [b.slug, b]));
    this.metricasRows = await read('bairros_metricas.json');
    for (const r of await read('imoveis.json')) {
      this.props.set(r.id, { ...r, bairro_nome: bySlug.get(r.bairro_slug)?.nome });
    }
    this._metricas = buildMetricas(this.metricasRows);
  }

  async close() {}

  async ping() {
    return true;
  }

  // ------------------------------------------------------------------ bairros
  async listBairros() {
    return this.bairros.map((b) => ({ ...b, metricas: this._metricas[b.slug] || {} }));
  }

  async getBairro(slug) {
    return this.bairros.find((b) => b.slug === slug) || null;
  }

  async nearestBairro(lat, lon) {
    return nearestBairro(this.bairros, lat, lon);
  }

  async getBairroMetricas(slug, finalidade) {
    return this._metricas[slug]?.[finalidade] || null;
  }

  // ------------------------------------------------------------------ imóveis
  _row(id) {
    const p = this.props.get(id);
    if (!p) return null;
    const a = this.audits.get(id);
    return { ...p, resultado: a?.resultado || null, analisado_em: a?.analisado_em || null };
  }

  _match(p, f, center) {
    if (p.finalidade !== f.finalidade) return false;
    if (f.tipo && p.tipo_imovel !== f.tipo) return false;
    if (f.area_min != null && p.area_util < f.area_min) return false;
    if (f.area_max != null && p.area_util > f.area_max) return false;
    if (f.quartos_min != null && p.quartos < f.quartos_min) return false;
    if (f.vagas_min != null && p.vagas_garagem < f.vagas_min) return false;
    if (f.preco_min != null && p.preco_anunciado < f.preco_min) return false;
    if (f.preco_max != null && p.preco_anunciado > f.preco_max) return false;
    if (center) {
      if (haversineKm(center.lat, center.lon, p.latitude, p.longitude) > f.raio_km) return false;
    } else if (f.bairro && p.bairro_slug !== f.bairro) {
      return false;
    }
    return true;
  }

  _center(f) {
    if (!(f.raio_km > 0)) return null;
    if (f.lat != null) return { lat: f.lat, lon: f.lon };
    const b = this.bairros.find((x) => x.slug === f.bairro);
    if (!b) throw badRequest(`Bairro desconhecido: ${f.bairro}`);
    return { lat: b.latitude, lon: b.longitude };
  }

  _filter(f, { analisadoApos } = {}) {
    if (f.bairro && !this.bairros.some((b) => b.slug === f.bairro)) throw badRequest(`Bairro desconhecido: ${f.bairro}`);
    const center = this._center(f);
    const out = [];
    for (const id of this.props.keys()) {
      const p = this.props.get(id);
      if (!this._match(p, f, center)) continue;
      const row = this._row(id);
      if (f.score_min != null && (row.resultado?.score_opportunity ?? -1) < f.score_min) continue;
      if (analisadoApos && !(row.analisado_em && new Date(row.analisado_em) > new Date(analisadoApos))) continue;
      out.push(row);
    }
    return out;
  }

  async searchProperties(f, { page = 1, limit = 24, analisadoApos } = {}) {
    const rows = this._filter(f, { analisadoApos });
    const groups = new Map();
    for (const r of rows) {
      const k = r.resultado?.status ?? null;
      const g = groups.get(k) || { status: k, n: 0, sum: 0 };
      g.n += 1;
      g.sum += r.resultado?.anomaly_percentage ?? 0;
      groups.set(k, g);
    }
    const summary = summarize([...groups.values()].map((g) => ({ status: g.status, n: g.n, avg_anomaly: g.n ? g.sum / g.n : null })));

    const filtered = f.status?.length ? rows.filter((r) => f.status.includes(r.resultado?.status)) : rows;
    filtered.sort(SORTS[f.sort] || SORTS.oportunidade);
    const slice = filtered.slice((page - 1) * limit, page * limit);
    return { rows: slice.map((r) => propertyView(r)), total: filtered.length, summary };
  }

  async getProperty(id) {
    const r = this._row(id);
    return r ? propertyView(r, { full: true }) : null;
  }

  async findPropertyByUrl(url) {
    for (const p of this.props.values()) if (p.url_anuncio && normalize(p.url_anuncio) === url) return this.getProperty(p.id);
    return null;
  }

  async listUnaudited(limit = 200) {
    const out = [];
    for (const p of this.props.values()) {
      if (!this.audits.has(p.id)) out.push(propertyView(this._row(p.id)));
      if (out.length >= limit) break;
    }
    return out;
  }

  async listForAudit({ afterId = '', limit = 200 } = {}) {
    return [...this.props.keys()].sort().filter((id) => id > afterId).slice(0, limit).map((id) => propertyView(this._row(id)));
  }

  async counts() {
    return { total: this.props.size, audited: this.audits.size };
  }

  async saveAudit(imovelId, resultado) {
    this.audits.set(imovelId, { resultado, analisado_em: new Date().toISOString() });
  }

  async mapPoints(f, { limit = 3000 } = {}) {
    return this._filter(f)
      .filter((r) => !f.status?.length || f.status.includes(r.resultado?.status))
      .slice(0, limit)
      .map((r) => ({
        id: r.id,
        bairro: r.bairro_nome,
        lat: r.latitude,
        lon: r.longitude,
        status: r.resultado?.status ?? null,
        anomaly: r.resultado?.anomaly_percentage ?? null,
        score: r.resultado?.score_opportunity ?? null,
        m2_real: r.resultado?.price_per_m2_actual ?? r.preco_anunciado / r.area_util,
        m2_est: r.resultado?.price_per_m2_estimated ?? null,
        preco: r.preco_anunciado,
      }));
  }

  async microRegionStats({ lat, lon, finalidade, raioM, excluirId }) {
    const vals = [];
    for (const p of this.props.values()) {
      if (p.finalidade !== finalidade || p.id === excluirId) continue;
      if (haversineKm(lat, lon, p.latitude, p.longitude) * 1000 <= raioM) vals.push(p.preco_anunciado / p.area_util);
    }
    if (!vals.length) return { n: 0, preco_m2_medio: null, preco_m2_mediano: null };
    return {
      n: vals.length,
      preco_m2_medio: round(vals.reduce((a, b) => a + b, 0) / vals.length),
      preco_m2_mediano: round(median(vals)),
    };
  }

  /** Micro-regiões: no modo memória, células de ~epsM metros com ao menos minPts imóveis (o PgStore usa DBSCAN). */
  async microRegions(finalidade, { epsM = 400, minPts = 5 } = {}) {
    const step = epsM / 111_320; // graus de latitude por metro (aprox.)
    const cells = new Map();
    for (const p of this.props.values()) {
      if (p.finalidade !== finalidade) continue;
      const key = `${Math.floor(p.latitude / step)}:${Math.floor(p.longitude / step)}`;
      (cells.get(key) || cells.set(key, []).get(key)).push(p);
    }
    const out = [];
    let id = 0;
    for (const g of cells.values()) {
      if (g.length < minPts) continue;
      const mode = [...g.reduce((m, p) => m.set(p.bairro_nome, (m.get(p.bairro_nome) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1])[0][0];
      out.push({
        cluster_id: id++,
        n_imoveis: g.length,
        preco_m2_medio: round(g.reduce((a, p) => a + p.preco_anunciado / p.area_util, 0) / g.length),
        centro_lat: g.reduce((a, p) => a + p.latitude, 0) / g.length,
        centro_lon: g.reduce((a, p) => a + p.longitude, 0) / g.length,
        bairro_dominante: mode,
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ usuários
  async createUser({ email, nome, senha_hash, papel = 'b2c' }) {
    const e = email.toLowerCase();
    if ([...this.users.values()].some((u) => u.email === e)) throw conflict('E-mail já cadastrado');
    const u = { id: crypto.randomUUID(), email: e, nome, senha_hash, papel, criado_em: new Date().toISOString() };
    this.users.set(u.id, u);
    return u;
  }

  async findUserByEmail(email) {
    return [...this.users.values()].find((u) => u.email === String(email).toLowerCase()) || null;
  }

  async findUserById(id) {
    return this.users.get(id) || null;
  }

  // ------------------------------------------------------------------ consultas salvas
  async createSavedSearch({ usuario_id, nome, filtros }) {
    const s = { id: crypto.randomUUID(), usuario_id, nome, filtros, criado_em: new Date().toISOString() };
    this.saved.set(s.id, s);
    return s;
  }

  async listSavedSearches(usuarioId) {
    return [...this.saved.values()].filter((s) => s.usuario_id === usuarioId).sort((a, b) => b.criado_em.localeCompare(a.criado_em));
  }

  async getSavedSearch(id) {
    return this.saved.get(id) || null;
  }

  async deleteSavedSearch(usuarioId, id) {
    const s = this.saved.get(id);
    if (!s || s.usuario_id !== usuarioId) return false;
    this.saved.delete(id);
    for (const a of [...this.alerts.values()]) if (a.consulta_id === id) await this.deleteAlert(usuarioId, a.id);
    return true;
  }

  // ------------------------------------------------------------------ alertas
  async createAlert({ usuario_id, consulta_id, desconto_min_pct }) {
    const a = { id: crypto.randomUUID(), usuario_id, consulta_id, desconto_min_pct, ativo: true, ultima_verificacao: new Date().toISOString(), criado_em: new Date().toISOString() };
    this.alerts.set(a.id, a);
    return a;
  }

  async listAlerts(usuarioId) {
    return [...this.alerts.values()]
      .filter((a) => a.usuario_id === usuarioId)
      .map((a) => ({ ...a, consulta_nome: this.saved.get(a.consulta_id)?.nome }));
  }

  async getAlert(usuarioId, id) {
    const a = this.alerts.get(id);
    return a && a.usuario_id === usuarioId ? a : null;
  }

  async updateAlert(usuarioId, id, patch) {
    const a = await this.getAlert(usuarioId, id);
    if (!a) return null;
    if (patch.ativo !== undefined) a.ativo = patch.ativo;
    if (patch.desconto_min_pct !== undefined) a.desconto_min_pct = patch.desconto_min_pct;
    return a;
  }

  async touchAlert(id, when = new Date()) {
    const a = this.alerts.get(id);
    if (a) a.ultima_verificacao = when.toISOString();
  }

  async deleteAlert(usuarioId, id) {
    const a = await this.getAlert(usuarioId, id);
    if (!a) return false;
    this.alerts.delete(id);
    this.events = this.events.filter((e) => e.alerta_id !== id);
    return true;
  }

  async listActiveAlerts() {
    return [...this.alerts.values()].filter((a) => a.ativo);
  }

  /** Retorna true se o evento é novo (índice único alerta+imóvel). */
  async recordAlertEvent({ alerta_id, imovel_id, anomalia_pct }) {
    if (this.events.some((e) => e.alerta_id === alerta_id && e.imovel_id === imovel_id)) return false;
    this.events.push({ id: this.events.length + 1, alerta_id, imovel_id, anomalia_pct, visto: false, criado_em: new Date().toISOString() });
    return true;
  }

  async listAlertEvents(usuarioId, { unseenOnly = false, limit = 50 } = {}) {
    const mine = new Set([...this.alerts.values()].filter((a) => a.usuario_id === usuarioId).map((a) => a.id));
    return this.events
      .filter((e) => mine.has(e.alerta_id) && (!unseenOnly || !e.visto))
      .sort((a, b) => b.criado_em.localeCompare(a.criado_em))
      .slice(0, limit)
      .map((e) => {
        const p = this.props.get(e.imovel_id);
        return { ...e, titulo: p?.titulo, bairro: p?.bairro_nome, preco_anunciado: p?.preco_anunciado, finalidade: p?.finalidade };
      });
  }

  async markEventsSeen(usuarioId, ids) {
    const mine = new Set([...this.alerts.values()].filter((a) => a.usuario_id === usuarioId).map((a) => a.id));
    let n = 0;
    for (const e of this.events) if (mine.has(e.alerta_id) && (!ids || ids.includes(e.id)) && !e.visto) ((e.visto = true), n++);
    return n;
  }
}

export function normalize(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(k)) u.searchParams.delete(k);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return String(url).trim();
  }
}
