// Testes de integração da API com o store em memória (db/seed/*.json) e um motor FALSO e determinístico.
// Não exigem Postgres nem Python:   npm test
// (O fluxo real com Postgres/PostGIS + motor XGBoost é coberto por scripts/smoke.mjs.)
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

// Os limitadores leem a configuração na importação: afrouxa antes de importar o app.
process.env.RATE_LIMIT_PER_MIN = '100000';
process.env.RATE_LIMIT_AUDIT_PER_MIN = '100000';
process.env.RATE_LIMIT_AUTH_PER_15MIN = '1000';
process.env.ADMIN_KEY = 'chave-de-teste-admin';
process.env.WEB_DIR = new URL('./fixtures', import.meta.url).pathname;
delete process.env.DATABASE_URL;

const { createApp } = await import('../src/app.js');
const { config } = await import('../src/config.js');
const { auditPending } = await import('../src/services/audit.js');
const { createStore } = await import('../src/store/index.js');

const r2 = (x) => Math.round(x * 100) / 100;

/** Motor falso: valor justo = média do bairro (contexto_bairro) ou, sem ela, R$ 9.000/m² (venda) / R$ 45/m² (aluguel). */
function fakeResult(item) {
  const m2 = item.contexto_bairro?.preco_m2_medio ?? (item.finalidade === 'aluguel' ? 45 : 9000);
  const fair = m2 * item.area_util;
  const asking = item.preco_anunciado;
  const anomaly = ((asking - fair) / fair) * 100;
  const status = anomaly <= -10 ? 'SUBAVALIADO' : anomaly >= 10 ? 'SUPERAVALIADO' : 'PRECO_JUSTO';
  const z = Math.log(asking / fair) / 0.08;
  return {
    property_id: item.property_id ?? null,
    asking_price: asking,
    estimated_fair_price: r2(fair),
    price_per_m2_actual: r2(asking / item.area_util),
    price_per_m2_estimated: m2,
    status,
    anomaly_percentage: r2(anomaly),
    score_opportunity: Math.max(0, Math.min(100, Math.round(50 - 12 * z))),
    shap_explanations: [
      { feature: 'area_util', label: 'Área útil', impact_value: 1000, impact_per_m2: 10, impact_pct: 2, shap_value: 0.02, direction: 'aumenta', value_label: `${item.area_util} m²`, description: 'Área útil: teste' },
    ],
    location_context: { neighborhood: item.bairro ?? 'Teste', neighborhood_avg_m2: m2, asking_vs_neighborhood_pct: null, fair_vs_neighborhood_pct: null, dist_metro_km: 0.5, nearest_metro: 'Estação Teste' },
    finalidade: item.finalidade,
    residual_normalized: r2(z),
    severity: status === 'PRECO_JUSTO' ? 'nenhuma' : 'moderada',
    fair_price_interval: { confidence: 0.8, low: r2(fair * 0.9), high: r2(fair * 1.1) },
    baseline: { price_per_m2: 8000, price_total: 8000 * item.area_util, note: 'base de teste' },
    explanation_text: 'Texto de teste.',
    caveats: [],
    warnings: [],
    model: { version: 'stub-1', sigma: 0.08, shap_backend: 'stub' },
  };
}

const fakeEngine = {
  calls: 0,
  async health() { return { status: 'ok', threshold_pct: 10 }; },
  async info() {
    const m = { version: 'stub-1', trained_at: '2026-01-01T00:00:00Z', sigma: 0.08, metrics: { mape_pct: 6, r2_log: 0.93 }, n_train: 1000, data_source: 'synthetic' };
    return { venda: m, aluguel: m };
  },
  async auditOne(item) { this.calls += 1; return fakeResult(item); },
  async auditMany(items) { this.calls += 1; return items.map(fakeResult); },
};

let base;
let server;
let store;
let sample; // um imóvel de venda qualquer

async function api(path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* sem JSON */ }
  return { status: res.status, json, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}

before(async () => {
  store = createStore(config);
  await store.init();
  await auditPending({ store, engine: fakeEngine });
  server = createApp({ store, engine: fakeEngine }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  sample = (await store.searchProperties({ finalidade: 'venda', sort: 'oportunidade' }, { limit: 1 })).rows[0];
});

after(async () => {
  await new Promise((r) => server.close(r));
  await store.close();
});

describe('saúde e configuração', () => {
  it('GET /health informa banco, motor e contagem', async () => {
    const { status, json } = await api('/health');
    assert.equal(status, 200);
    assert.equal(json.status, 'ok');
    assert.ok(json.properties.total > 100);
    assert.equal(json.properties.audited, json.properties.total);
  });

  it('GET /config traz tiles, limiar e resumo dos modelos', async () => {
    const { json } = await api('/config');
    assert.equal(json.threshold_pct, 10);
    assert.ok(json.tiles.url.includes('{z}'));
    assert.equal(json.models.venda.synthetic_data, true);
  });

  it('rota inexistente devolve 404 em JSON', async () => {
    const { status, json } = await api('/nao-existe');
    assert.equal(status, 404);
    assert.equal(json.error.code, 'NOT_FOUND');
  });
});

describe('busca e filtros', () => {
  it('lista imóveis auditados, com resumo por status', async () => {
    const { json } = await api('/properties?finalidade=venda&limit=5');
    assert.equal(json.items.length, 5);
    assert.ok(['SUBAVALIADO', 'PRECO_JUSTO', 'SUPERAVALIADO'].includes(json.items[0].status));
    assert.equal(json.summary.undervalued + json.summary.fair + json.summary.overvalued, json.total);
  });

  it('filtra por bairro, tipo, área, quartos e vagas', async () => {
    const { json } = await api('/properties?finalidade=venda&bairro=Pinheiros&tipo=apartamento&area_min=50&area_max=120&quartos_min=2&vagas_min=1&limit=100');
    assert.ok(json.items.length > 0);
    for (const p of json.items) {
      assert.equal(p.neighborhood, 'Pinheiros');
      assert.equal(p.tipo, 'apartamento');
      assert.ok(p.attributes.area_util >= 50 && p.attributes.area_util <= 120);
      assert.ok(p.attributes.quartos >= 2 && p.attributes.vagas_garagem >= 1);
    }
  });

  it('raio em km a partir de lat/lng amplia a busca além do bairro', async () => {
    const so = await api('/properties?finalidade=venda&bairro=Pinheiros&limit=1');
    const raio = await api('/properties?finalidade=venda&lat=-23.5667&lng=-46.6917&raio_km=3&limit=1');
    assert.ok(raio.json.total > so.json.total);
  });

  it('filtra por status e ordena por maior desconto', async () => {
    const { json } = await api('/properties?finalidade=venda&status=SUBAVALIADO&sort=desconto&limit=20');
    assert.ok(json.items.length > 1);
    assert.ok(json.items.every((p) => p.status === 'SUBAVALIADO' && p.anomaly_percentage <= -10));
    const pcts = json.items.map((p) => p.anomaly_percentage);
    assert.deepEqual(pcts, [...pcts].sort((a, b) => a - b));
  });

  it('rejeita filtros inválidos com 400 e detalhes por campo', async () => {
    const { status, json } = await api('/properties?area_min=200&area_max=100');
    assert.equal(status, 400);
    assert.equal(json.error.code, 'VALIDATION_ERROR');
    assert.equal(json.error.details[0].path, 'area_min');
    assert.equal((await api('/properties?bairro=Atlantida')).status, 400);
    assert.equal((await api('/properties?sort=aleatorio')).status, 400);
  });

  it('detalhe do imóvel inclui a auditoria completa; id inexistente dá 404', async () => {
    const { status, json } = await api(`/properties/${sample.id}`);
    assert.equal(status, 200);
    assert.equal(json.property_id, sample.id);
    assert.ok(json.audit.shap_explanations.length > 0);
    assert.equal((await api('/properties/IMV-99999999')).status, 404);
    assert.equal((await api('/properties/abc')).status, 400);
  });

  it('lista bairros com média de R$/m² e traz o histórico mensal', async () => {
    const { json } = await api('/neighborhoods?finalidade=venda');
    assert.ok(json.items.length >= 10);
    assert.ok(json.items.every((n) => n.avg_price_per_m2 > 0));
    const h = await api(`/neighborhoods/${json.items[0].slug}/history?finalidade=venda`);
    assert.ok(h.json.serie.length >= 6);
  });

  it('mapa de calor devolve pontos e células agregadas', async () => {
    const { json } = await api('/heatmap?finalidade=venda');
    assert.ok(json.points.length > 100);
    assert.ok(json.cells.length > 5 && json.cells.length < json.points.length);
    assert.ok(json.points[0].lat && json.points[0].lng && json.points[0].status);
  });
});

describe('POST /audit-property', () => {
  const REQUIRED = ['property_id', 'asking_price', 'estimated_fair_price', 'price_per_m2_actual', 'price_per_m2_estimated',
    'status', 'anomaly_percentage', 'score_opportunity', 'shap_explanations', 'location_context'];

  it('imóvel cadastrado: devolve o contrato do produto', async () => {
    const { status, json } = await api('/audit-property', { method: 'POST', body: { property_id: sample.id } });
    assert.equal(status, 200);
    for (const k of REQUIRED) assert.ok(k in json, `falta ${k}`);
    assert.equal(json.property_id, sample.id);
    assert.equal(json.location_context.neighborhood.length > 0, true);
  });

  it('auditoria avulsa (sem gravar) pelo bairro', async () => {
    const before = (await api('/health')).json.properties.total;
    const { status, json } = await api('/audit-property', {
      method: 'POST',
      body: { finalidade: 'venda', tipo: 'apartamento', bairro: 'Moema', area_util: 80, quartos: 2, vagas_garagem: 1, asking_price: 500000 },
    });
    assert.equal(status, 200);
    for (const k of REQUIRED) assert.ok(k in json, `falta ${k}`);
    assert.equal(json.status, 'SUBAVALIADO'); // 500 mil contra ~80 m² × média de Moema
    assert.equal((await api('/health')).json.properties.total, before);
  });

  it('valida a entrada: preço, localização e suítes', async () => {
    const post = (body) => api('/audit-property', { method: 'POST', body });
    const semPreco = await post({ finalidade: 'venda', bairro: 'Moema', area_util: 80 });
    assert.equal(semPreco.status, 400);
    assert.ok(semPreco.json.error.details.some((d) => d.path === 'asking_price'));
    assert.equal((await post({ finalidade: 'venda', area_util: 80, asking_price: 1e6 })).status, 400); // sem bairro nem lat/lng
    assert.equal((await post({ bairro: 'Moema', area_util: 80, quartos: 1, suites: 3, asking_price: 1e6 })).status, 400);
    assert.equal((await post({ bairro: 'Moema', area_util: 3, asking_price: 1e6 })).status, 400);
    assert.equal((await post({ property_id: 'qualquer coisa' })).status, 400);
  });

  it('busca imóvel pelo link do anúncio e não sai buscando na internet', async () => {
    const miss = await api('/properties/by-url?url=' + encodeURIComponent('https://exemplo.com.br/anuncio/inexistente'));
    assert.equal(miss.status, 404);
    assert.equal(miss.json.error.code, 'LISTING_NOT_FOUND');
    assert.equal((await api('/properties/by-url?url=isso-nao-e-link')).status, 400);
  });
});

describe('contas, buscas salvas e alertas', () => {
  const email = `teste-${Date.now()}@exemplo.com`;
  let cookie;

  it('cadastra, mantém a sessão por cookie httpOnly e encerra', async () => {
    const reg = await api('/auth/register', { method: 'POST', body: { nome: 'Ana Teste', email, senha: 'senha-bem-longa-1' } });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.role, 'b2c');
    assert.ok(!('senha_hash' in reg.json.user));
    cookie = reg.cookie;
    assert.match(cookie, /^fr_session=/);
    assert.equal((await api('/auth/me', { cookie })).json.user.email, email);
    assert.equal((await api('/auth/me')).status, 401);
  });

  it('rejeita e-mail repetido, senha curta e senha errada', async () => {
    assert.equal((await api('/auth/register', { method: 'POST', body: { nome: 'Outra', email, senha: 'senha-bem-longa-1' } })).status, 409);
    assert.equal((await api('/auth/register', { method: 'POST', body: { nome: 'Curta', email: 'x@y.com', senha: '123' } })).status, 400);
    assert.equal((await api('/auth/login', { method: 'POST', body: { email, senha: 'errada-errada' } })).status, 401);
    assert.equal((await api('/auth/login', { method: 'POST', body: { email, senha: 'senha-bem-longa-1' } })).status, 200);
  });

  it('exige login nas rotas de buscas e alertas', async () => {
    assert.equal((await api('/saved-queries')).status, 401);
    assert.equal((await api('/alerts')).status, 401);
  });

  it('salva uma busca com alerta, mostra as oportunidades atuais e marca como lidas', async () => {
    const filters = { finalidade: 'venda', tipo: 'apartamento', bairro: 'Pinheiros', quartos_min: 2 };
    const c = await api('/saved-queries', { method: 'POST', cookie, body: { name: 'Apês em Pinheiros', filters, alert_enabled: true, alert_min_discount_pct: 10 } });
    assert.equal(c.status, 201);
    assert.equal(c.json.filters.bairro, 'Pinheiros'); // volta como nome, não slug
    assert.equal(c.json.alert_enabled, true);
    assert.ok(c.json.unread_alerts > 0, 'o alerta recém-criado deve listar oportunidades existentes');

    const list = await api('/saved-queries', { cookie });
    assert.equal(list.json.items.length, 1);

    const al = await api('/alerts', { cookie });
    assert.equal(al.json.unread, c.json.unread_alerts);
    assert.ok(al.json.items[0].property.anomaly_percentage <= -10);
    assert.equal(al.json.items[0].query.name, 'Apês em Pinheiros');

    assert.equal((await api(`/alerts/${al.json.items[0].id}/read`, { method: 'POST', cookie })).status, 204);
    assert.equal((await api('/alerts', { cookie })).json.unread, al.json.unread - 1);
    const all = await api('/alerts/read-all', { method: 'POST', cookie });
    assert.equal(all.json.updated, al.json.unread - 1);
    assert.equal((await api('/alerts/read-all', { method: 'POST', cookie })).json.updated, 0);
  });

  it('liga/desliga o alerta e apaga a busca; outro usuário não enxerga a busca alheia', async () => {
    const id = (await api('/saved-queries', { cookie })).json.items[0].id;
    const off = await api(`/saved-queries/${id}`, { method: 'PATCH', cookie, body: { alert_enabled: false } });
    assert.equal(off.json.alert_enabled, false);

    const outro = await api('/auth/register', { method: 'POST', body: { nome: 'Beto', email: `beto-${Date.now()}@exemplo.com`, senha: 'senha-bem-longa-2' } });
    assert.equal((await api(`/saved-queries/${id}`, { method: 'DELETE', cookie: outro.cookie })).status, 404);
    assert.equal((await api(`/saved-queries/${id}`, { method: 'PATCH', cookie: outro.cookie, body: { alert_enabled: true } })).status, 404);

    assert.equal((await api(`/saved-queries/${id}`, { method: 'DELETE', cookie })).status, 204);
    assert.equal((await api('/saved-queries', { cookie })).json.items.length, 0);
  });

  it('bloqueia escrita com sessão por cookie vinda de outra origem (CSRF)', async () => {
    const res = await fetch(`${base}/api/v1/saved-queries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: 'https://site-malicioso.example' },
      body: JSON.stringify({ name: 'x', filters: {} }),
    });
    assert.equal(res.status, 403);
  });
});

describe('administração', () => {
  it('só entra com chave de admin ou papel admin', async () => {
    assert.equal((await api('/admin/reaudit')).status, 401);
    assert.equal((await api('/admin/reaudit', { headers: { 'x-admin-key': 'errada' } })).status, 401);
    const ok = await api('/admin/reaudit', { headers: { 'x-admin-key': process.env.ADMIN_KEY } });
    assert.equal(ok.status, 200);
  });

  it('reaudita em segundo plano e roda os alertas sob demanda', async () => {
    const h = { 'x-admin-key': process.env.ADMIN_KEY };
    const start = await api('/admin/reaudit', { method: 'POST', headers: h });
    assert.equal(start.status, 202);
    for (let i = 0; i < 50; i++) {
      const s = (await api('/admin/reaudit', { headers: h })).json;
      if (!s.running) {
        assert.equal(s.error, null);
        assert.ok(s.done > 100);
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const run = await api('/admin/run-alerts', { method: 'POST', headers: h });
    assert.equal(run.status, 200);
    assert.ok('checked' in run.json);
  });

  it('contas públicas não conseguem virar admin pelo cadastro', async () => {
    const reg = await api('/auth/register', { method: 'POST', body: { nome: 'Esperto', email: `e-${Date.now()}@exemplo.com`, senha: 'senha-bem-longa-3', papel: 'admin' } });
    assert.equal(reg.json.user.role, 'b2c');
    assert.equal((await api('/admin/reaudit', { cookie: reg.cookie })).status, 403);
  });
});
