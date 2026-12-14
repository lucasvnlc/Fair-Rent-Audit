import pg from 'pg';
import { badRequest, conflict } from '../lib/errors.js';
import { buildMetricas, nearestBairro, propertyView, summarize } from './shared.js';

// numeric/bigint → Number; date → string 'YYYY-MM-DD' (evita deslocamento de fuso)
pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
pg.types.setTypeParser(1082, (v) => v);

// colunas expostas pela view (sem a coluna geography `geom`)
const COLS = `v.id, v.titulo, v.finalidade, v.tipo_imovel, v.endereco, v.latitude, v.longitude, v.area_util,
  v.quartos, v.suites, v.banheiros, v.vagas_garagem, v.andar, v.tem_elevador, v.idade_predio, v.taxa_condominio,
  v.preco_anunciado, v.url_anuncio, v.anunciado_em, v.bairro_slug, v.bairro_nome, v.resultado, v.analisado_em`;

const ORDER = {
  oportunidade: 'v.score_oportunidade DESC NULLS LAST, v.id',
  desconto: 'v.anomalia_pct ASC NULLS LAST, v.id',
  sobrepreco: 'v.anomalia_pct DESC NULLS LAST, v.id',
  preco_asc: 'v.preco_anunciado ASC, v.id',
  preco_desc: 'v.preco_anunciado DESC, v.id',
  m2_asc: '(v.preco_anunciado / v.area_util) ASC, v.id',
  area_desc: 'v.area_util DESC, v.id',
  recentes: 'v.anunciado_em DESC NULLS LAST, v.id',
};

export class PgStore {
  kind = 'postgres';

  constructor({ databaseUrl }) {
    this.pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
    this.bairros = [];
    this._metricas = {};
  }

  async init() {
    await this.pool.query('SELECT 1');
    await this.reloadBairros();
  }

  async close() {
    await this.pool.end();
  }

  async ping() {
    await this.pool.query('SELECT 1');
    return true;
  }

  q(sql, params) {
    return this.pool.query(sql, params);
  }

  async reloadBairros() {
    const { rows } = await this.q(`SELECT id, slug, nome, cidade, uf, ST_Y(centro::geometry) AS latitude,
                                          ST_X(centro::geometry) AS longitude, raio_m FROM bairros ORDER BY nome`);
    this.bairros = rows;
    const m = await this.q(`SELECT b.slug AS bairro_slug, m.finalidade, m.referencia, m.preco_m2_medio,
                                   m.condominio_m2_medio, m.n_anuncios
                            FROM bairros_metricas m JOIN bairros b ON b.id = m.bairro_id`);
    this._metricas = buildMetricas(m.rows);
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
  _center(f) {
    if (!(f.raio_km > 0)) return null;
    if (f.lat != null) return { lat: f.lat, lon: f.lon };
    const b = this.bairros.find((x) => x.slug === f.bairro);
    if (!b) throw badRequest(`Bairro desconhecido: ${f.bairro}`);
    return { lat: b.latitude, lon: b.longitude };
  }

  /** Monta o WHERE parametrizado (sem o filtro de status). Empilha valores em `params`. */
  _where(f, params, { analisadoApos } = {}) {
    if (f.bairro && !this.bairros.some((b) => b.slug === f.bairro)) throw badRequest(`Bairro desconhecido: ${f.bairro}`);
    const p = (v) => (params.push(v), `$${params.length}`);
    const w = [`v.finalidade = ${p(f.finalidade)}::finalidade_t`];
    if (f.tipo) w.push(`v.tipo_imovel = ${p(f.tipo)}::tipo_imovel_t`);
    if (f.area_min != null) w.push(`v.area_util >= ${p(f.area_min)}`);
    if (f.area_max != null) w.push(`v.area_util <= ${p(f.area_max)}`);
    if (f.quartos_min != null) w.push(`v.quartos >= ${p(f.quartos_min)}`);
    if (f.vagas_min != null) w.push(`v.vagas_garagem >= ${p(f.vagas_min)}`);
    if (f.preco_min != null) w.push(`v.preco_anunciado >= ${p(f.preco_min)}`);
    if (f.preco_max != null) w.push(`v.preco_anunciado <= ${p(f.preco_max)}`);
    if (f.score_min != null) w.push(`v.score_oportunidade >= ${p(f.score_min)}`);
    if (analisadoApos) w.push(`v.analisado_em > ${p(analisadoApos)}::timestamptz`);
    const c = this._center(f);
    if (c) {
      // PostGIS: busca por raio com índice GiST (geography → metros)
      w.push(`ST_DWithin(v.geom, ST_SetSRID(ST_MakePoint(${p(c.lon)}, ${p(c.lat)}), 4326)::geography, ${p(f.raio_km * 1000)})`);
    } else if (f.bairro) {
      w.push(`v.bairro_slug = ${p(f.bairro)}`);
    }
    return w.join(' AND ');
  }

  async searchProperties(f, { page = 1, limit = 24, analisadoApos } = {}) {
    const params = [];
    const where = this._where(f, params, { analisadoApos });

    const sum = await this.q(
      `SELECT v.status, count(*)::int AS n, avg(v.anomalia_pct) AS avg_anomaly
         FROM imoveis_auditados v WHERE ${where} GROUP BY v.status`,
      params,
    );
    const summary = summarize(sum.rows);

    const dataParams = [...params];
    let w2 = where;
    if (f.status?.length) {
      dataParams.push(f.status);
      w2 += ` AND v.status = ANY($${dataParams.length}::status_auditoria_t[])`;
    }
    dataParams.push(limit, (page - 1) * limit);
    const { rows } = await this.q(
      `SELECT ${COLS} FROM imoveis_auditados v WHERE ${w2}
        ORDER BY ${ORDER[f.sort] || ORDER.oportunidade}
        LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams,
    );
    const total = f.status?.length
      ? sum.rows.filter((r) => f.status.includes(r.status)).reduce((a, r) => a + r.n, 0)
      : summary.total;
    return { rows: rows.map((r) => propertyView(r)), total, summary };
  }

  async _one(where, param) {
    const { rows } = await this.q(`SELECT ${COLS} FROM imoveis_auditados v WHERE ${where}`, [param]);
    return rows[0] ? propertyView(rows[0], { full: true }) : null;
  }

  getProperty(id) {
    return this._one('v.id = $1', id);
  }

  findPropertyByUrl(url) {
    // compara pela URL normalizada (sem barra final / utm_*) no lado SQL
    return this._one(`regexp_replace(lower(v.url_anuncio), '/+$', '') = regexp_replace(lower($1), '/+$', '')`, url);
  }

  async listUnaudited(limit = 200) {
    const { rows } = await this.q(
      `SELECT ${COLS} FROM imoveis_auditados v WHERE v.analise_id IS NULL ORDER BY v.id LIMIT $1`,
      [limit],
    );
    return rows.map((r) => propertyView(r));
  }

  /** Paginação por chave (id) sobre TODOS os imóveis; usada na reauditoria após retreinar o modelo. */
  async listForAudit({ afterId = '', limit = 200 } = {}) {
    const { rows } = await this.q(`SELECT ${COLS} FROM imoveis_auditados v WHERE v.id > $1 ORDER BY v.id LIMIT $2`, [afterId, limit]);
    return rows.map((r) => propertyView(r));
  }

  async counts() {
    const { rows } = await this.q(
      `SELECT (SELECT count(*) FROM imoveis)::int AS total,
              (SELECT count(DISTINCT imovel_id) FROM analises_auditoria)::int AS audited`,
    );
    return rows[0];
  }

  async saveAudit(imovelId, r) {
    await this.q(
      `INSERT INTO analises_auditoria (imovel_id, modelo_versao, preco_justo, preco_m2_real, preco_m2_estimado,
                                       anomalia_pct, residuo_normalizado, score_oportunidade, status, resultado)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::status_auditoria_t, $10::jsonb)`,
      [imovelId, r.model?.version ?? 'n/d', r.estimated_fair_price, r.price_per_m2_actual, r.price_per_m2_estimated,
        r.anomaly_percentage, r.residual_normalized, r.score_opportunity, r.status, JSON.stringify(r)],
    );
  }

  async mapPoints(f, { limit = 3000 } = {}) {
    const params = [];
    let where = this._where(f, params);
    if (f.status?.length) {
      params.push(f.status);
      where += ` AND v.status = ANY($${params.length}::status_auditoria_t[])`;
    }
    params.push(limit);
    const { rows } = await this.q(
      `SELECT v.id, v.bairro_nome AS bairro, v.latitude AS lat, v.longitude AS lon, v.status, v.anomalia_pct AS anomaly,
              v.score_oportunidade AS score, COALESCE(v.preco_m2_real, v.preco_anunciado / v.area_util) AS m2_real,
              v.preco_m2_estimado AS m2_est, v.preco_anunciado AS preco
         FROM imoveis_auditados v WHERE ${where} LIMIT $${params.length}`,
      params,
    );
    return rows;
  }

  async microRegionStats({ lat, lon, finalidade, raioM, excluirId }) {
    const { rows } = await this.q('SELECT * FROM fn_estatisticas_microrregiao($1, $2, $3::finalidade_t, $4, $5)', [
      lat, lon, finalidade, raioM, excluirId ?? null,
    ]);
    const r = rows[0];
    return { n: r.n, preco_m2_medio: r.preco_m2_medio, preco_m2_mediano: r.preco_m2_mediano };
  }

  /** Clusters de micro-regiões (DBSCAN no PostGIS). */
  async microRegions(finalidade, { epsM = 400, minPts = 5 } = {}) {
    const { rows } = await this.q('SELECT * FROM fn_microrregioes($1::finalidade_t, $2, $3)', [finalidade, epsM, minPts]);
    return rows;
  }

  // ------------------------------------------------------------------ usuários
  async createUser({ email, nome, senha_hash, papel = 'b2c' }) {
    try {
      const { rows } = await this.q(
        `INSERT INTO usuarios (email, nome, senha_hash, papel) VALUES ($1, $2, $3, $4::papel_t)
         RETURNING id, email::text AS email, nome, senha_hash, papel, criado_em`,
        [email, nome, senha_hash, papel],
      );
      return rows[0];
    } catch (e) {
      if (e.code === '23505') throw conflict('E-mail já cadastrado');
      throw e;
    }
  }

  async findUserByEmail(email) {
    const { rows } = await this.q('SELECT id, email::text AS email, nome, senha_hash, papel FROM usuarios WHERE email = $1', [email]);
    return rows[0] || null;
  }

  async findUserById(id) {
    const { rows } = await this.q('SELECT id, email::text AS email, nome, senha_hash, papel FROM usuarios WHERE id = $1', [id]);
    return rows[0] || null;
  }

  // ------------------------------------------------------------------ consultas salvas
  async createSavedSearch({ usuario_id, nome, filtros }) {
    const { rows } = await this.q(
      'INSERT INTO consultas_salvas (usuario_id, nome, filtros) VALUES ($1, $2, $3::jsonb) RETURNING *',
      [usuario_id, nome, JSON.stringify(filtros)],
    );
    return rows[0];
  }

  async listSavedSearches(usuarioId) {
    const { rows } = await this.q('SELECT * FROM consultas_salvas WHERE usuario_id = $1 ORDER BY criado_em DESC', [usuarioId]);
    return rows;
  }

  async getSavedSearch(id) {
    const { rows } = await this.q('SELECT * FROM consultas_salvas WHERE id = $1', [id]);
    return rows[0] || null;
  }

  async deleteSavedSearch(usuarioId, id) {
    const r = await this.q('DELETE FROM consultas_salvas WHERE id = $1 AND usuario_id = $2', [id, usuarioId]);
    return r.rowCount > 0;
  }

  // ------------------------------------------------------------------ alertas
  async createAlert({ usuario_id, consulta_id, desconto_min_pct }) {
    const { rows } = await this.q(
      'INSERT INTO alertas (usuario_id, consulta_id, desconto_min_pct) VALUES ($1, $2, $3) RETURNING *',
      [usuario_id, consulta_id, desconto_min_pct],
    );
    return rows[0];
  }

  async listAlerts(usuarioId) {
    const { rows } = await this.q(
      `SELECT a.*, c.nome AS consulta_nome FROM alertas a JOIN consultas_salvas c ON c.id = a.consulta_id
        WHERE a.usuario_id = $1 ORDER BY a.criado_em DESC`,
      [usuarioId],
    );
    return rows;
  }

  async getAlert(usuarioId, id) {
    const { rows } = await this.q('SELECT * FROM alertas WHERE id = $1 AND usuario_id = $2', [id, usuarioId]);
    return rows[0] || null;
  }

  async updateAlert(usuarioId, id, patch) {
    const { rows } = await this.q(
      `UPDATE alertas SET ativo = COALESCE($3, ativo), desconto_min_pct = COALESCE($4, desconto_min_pct)
        WHERE id = $1 AND usuario_id = $2 RETURNING *`,
      [id, usuarioId, patch.ativo ?? null, patch.desconto_min_pct ?? null],
    );
    return rows[0] || null;
  }

  async touchAlert(id, when = new Date()) {
    await this.q('UPDATE alertas SET ultima_verificacao = $2 WHERE id = $1', [id, when]);
  }

  async deleteAlert(usuarioId, id) {
    const r = await this.q('DELETE FROM alertas WHERE id = $1 AND usuario_id = $2', [id, usuarioId]);
    return r.rowCount > 0;
  }

  async listActiveAlerts() {
    const { rows } = await this.q('SELECT * FROM alertas WHERE ativo');
    return rows;
  }

  async recordAlertEvent({ alerta_id, imovel_id, anomalia_pct }) {
    const r = await this.q(
      `INSERT INTO alertas_eventos (alerta_id, imovel_id, anomalia_pct) VALUES ($1, $2, $3)
       ON CONFLICT (alerta_id, imovel_id) DO NOTHING`,
      [alerta_id, imovel_id, anomalia_pct],
    );
    return r.rowCount > 0;
  }

  async listAlertEvents(usuarioId, { unseenOnly = false, limit = 50 } = {}) {
    const { rows } = await this.q(
      `SELECT e.id, e.alerta_id, e.imovel_id, e.anomalia_pct, e.visto, e.criado_em,
              i.titulo, b.nome AS bairro, i.preco_anunciado, i.finalidade
         FROM alertas_eventos e
         JOIN alertas a ON a.id = e.alerta_id
         JOIN imoveis i ON i.id = e.imovel_id
         JOIN bairros b ON b.id = i.bairro_id
        WHERE a.usuario_id = $1 AND ($2::boolean = false OR e.visto = false)
        ORDER BY e.criado_em DESC, e.id DESC LIMIT $3`,
      [usuarioId, unseenOnly, limit],
    );
    return rows;
  }

  async markEventsSeen(usuarioId, ids) {
    const r = await this.q(
      `UPDATE alertas_eventos e SET visto = true FROM alertas a
        WHERE a.id = e.alerta_id AND a.usuario_id = $1 AND e.visto = false
          AND ($2::bigint[] IS NULL OR e.id = ANY($2::bigint[]))`,
      [usuarioId, ids ?? null],
    );
    return r.rowCount;
  }
}
