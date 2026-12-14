// Gaveta "Explica-Preço": veredito, cascata SHAP, texto em linguagem natural, comparativo por m² e dados do imóvel.
import { api } from './api.js';
import { $, esc, initDialog, openDialog, toast } from './dom.js';
import {
  FIN_LABEL, TIPO_LABEL, STATUS, brl, fmtDate, num, pct, pctSigned, suffixOf,
} from './format.js';
import { gaugeHtml, gaugeKeyHtml } from './gauge.js';
import { ico } from './icons.js';
import { badgeHtml, threshold } from './results.js';
import { on } from './state.js';
import { cssVar } from './theme.js';
import { chartHeight, drawWaterfall } from './waterfall.js';

let chart = null;
let current = null;

// ------------------------------------------------------------------ modelo de visão
// Une imóvel cadastrado e auditoria avulsa. Os campos vêm direto do JSON do motor (contrato de /audit-property).
function viewFromEngine(a, extra) {
  const warnings = a.warnings ?? [];
  return {
    fin: a.finalidade, status: a.status, anomaly: a.anomaly_percentage, asking: a.asking_price, fair: a.estimated_fair_price,
    interval: a.fair_price_interval ? [a.fair_price_interval.low, a.fair_price_interval.high] : null,
    m2Actual: a.price_per_m2_actual, m2Est: a.price_per_m2_estimated,
    z: a.residual_normalized, significance: a.severity, score: a.score_opportunity, reliability: null,
    baseline: a.baseline.price_total, baselineArea: a.baseline.price_total / a.baseline.price_per_m2,
    shap: a.shap_explanations ?? [], text: a.explanation_text, note: a.baseline.note, caveats: a.caveats ?? [],
    ctx: a.location_context ?? {}, warnings, modelVersion: a.model?.version,
    ...extra,
  };
}

/** `d` = resposta de GET /properties/:id (resumo do imóvel + `audit` completo do motor). */
export function viewFromProperty(d) {
  return viewFromEngine(d.audit, {
    id: d.property_id, adHoc: false, title: d.titulo, bairro: d.neighborhood, tipo: d.tipo,
    attrs: d.attributes, url: d.url_anuncio, analyzedAt: d.analyzed_at,
  });
}

/** `r` = resposta de POST /audit-property; `form` = o que o usuário digitou (a API não devolve os atributos). */
export function viewFromAudit(r, form) {
  const bairro = r.location_context?.neighborhood ?? form.bairro ?? '';
  return viewFromEngine(r, {
    id: null, adHoc: true, tipo: form.tipo, bairro,
    title: `${TIPO_LABEL[form.tipo]} ${form.quartos} ${form.quartos === 1 ? 'quarto' : 'quartos'}, ${num(form.area_util)} m² · ${bairro}`,
    attrs: {
      area_util: form.area_util, quartos: form.quartos, suites: form.suites, vagas_garagem: form.vagas_garagem,
      andar: form.andar, tem_elevador: form.tem_elevador, taxa_condominio: form.taxa_condominio, idade_predio: form.idade_predio,
    },
    url: form.listing_url ?? null, analyzedAt: new Date().toISOString(),
  });
}

// ------------------------------------------------------------------ HTML
const signedBrl = (x) => `${x >= 0 ? '+' : '−'}${brl(Math.abs(x))}`;
const splitSentences = (t = '') => t.split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/).filter(Boolean);

const HERO_CAP = {
  SUBAVALIADO: 'abaixo do valor justo estimado',
  SUPERAVALIADO: 'acima do valor justo estimado',
  PRECO_JUSTO: 'de diferença: dentro da faixa de preço justo',
};

function head(v) {
  return `
    <header class="dr-head">
      <div>
        ${badgeHtml(v.status, v.anomaly)}
        <h2 id="drawer-title">${esc(v.title)}</h2>
        <p>${esc(v.bairro)} · ${FIN_LABEL[v.fin]}${v.id ? ` · ${esc(v.id)}` : ' · auditoria avulsa'}</p>
      </div>
      <button type="button" class="btn icon-btn" data-act="close" aria-label="Fechar a explicação">${ico('x', 18)}</button>
    </header>`;
}

function factsHtml(v) {
  const a = v.attrs;
  if (!a) return '';
  const rows = [
    ['Área útil', `${num(a.area_util)} m²`],
    ['Quartos', `${a.quartos}${a.suites ? ` (${a.suites} ${a.suites === 1 ? 'suíte' : 'suítes'})` : ''}`],
    ['Vagas de garagem', String(a.vagas_garagem)],
  ];
  if (v.tipo === 'apartamento') rows.push(['Andar', `${a.andar}º, ${a.tem_elevador ? 'com' : 'sem'} elevador`]);
  rows.push(['Condomínio', a.taxa_condominio > 0 ? `${brl(a.taxa_condominio)}/mês` : 'sem taxa']);
  rows.push(['Idade do imóvel', a.idade_predio <= 2 ? 'novo' : `${a.idade_predio} anos`]);
  if (v.ctx.dist_metro_km != null) {
    const d = v.ctx.dist_metro_km;
    rows.push(['Estação de metrô mais próxima', d < 1 ? `${num(d * 1000)} m` : `${num(d, 1)} km`]);
  }
  return `<dl class="facts">${rows.map(([k, val]) => `<div><dt>${k}</dt><dd>${esc(val)}</dd></div>`).join('')}</dl>`;
}

function barsHtml(v) {
  const rows = [
    { nm: 'Anunciado', val: v.m2Actual, cls: '', style: '' },
    { nm: 'Valor justo (IA)', val: v.m2Est, cls: '', style: '--c:var(--ink-2)' },
  ];
  if (v.ctx.neighborhood_avg_m2) rows.push({ nm: `Média em ${v.bairro}`, val: v.ctx.neighborhood_avg_m2, cls: '', style: '--c:var(--muted)' });
  const max = Math.max(...rows.map((r) => r.val));
  return `<div class="bars">${rows.map((r) => `
    <div class="bar-row" style="${r.style}">
      <span class="nm">${esc(r.nm)}</span>
      <span class="tr"><i style="width:${(r.val / max) * 100}%"></i></span>
      <span class="v">${brl(r.val)}</span>
    </div>`).join('')}</div>`;
}

function tableHtml(v) {
  const suf = suffixOf(v.fin);
  let cum = v.baseline;
  const body = v.shap.map((s) => {
    cum += s.impact_value;
    return `<tr>
      <td>${esc(s.label)}</td><td>${esc(s.value_label ?? s.description)}</td>
      <td class="num ${s.impact_pct >= 0 ? 'pos' : 'neg'}">${pctSigned(s.impact_pct, 1)}</td>
      <td class="num ${s.impact_value >= 0 ? 'pos' : 'neg'}">${signedBrl(s.impact_value)}${suf}</td>
      <td class="num">${brl(cum)}${suf}</td></tr>`;
  }).join('');
  return `<div class="tbl-wrap"><table class="tbl">
    <caption class="sr-only">Contribuição de cada fator para o valor justo estimado</caption>
    <thead><tr><th scope="col">Fator</th><th scope="col">Detalhe</th><th scope="col" class="num">Efeito</th><th scope="col" class="num">Em R$</th><th scope="col" class="num">Acumulado</th></tr></thead>
    <tbody>
      <tr><td><b>Imóvel médio do mercado</b></td><td>${v.baselineArea ? `${num(v.baselineArea)} m², ponto de partida` : 'ponto de partida'}</td><td class="num"></td><td class="num"></td><td class="num"><b>${brl(v.baseline)}${suf}</b></td></tr>
      ${body}
      <tr><td><b>Valor justo estimado</b></td><td></td><td class="num"></td><td class="num"></td><td class="num"><b>${brl(v.fair)}${suf}</b></td></tr>
    </tbody></table></div>`;
}

function bodyHtml(v) {
  const s = STATUS[v.status] ?? STATUS.PRECO_JUSTO;
  const suf = suffixOf(v.fin);
  const th = threshold();
  const [lo, hi] = v.interval ?? [];
  const sentences = splitSentences(v.text).map((t) => `<p class="prose">${esc(t)}</p>`).join('');
  const issues = [...v.warnings];
  if (v.reliability === 'baixa' && !issues.length) issues.push('Confiabilidade baixa: este imóvel está fora do que o modelo conhece bem.');
  const generic = 'o modelo não enxerga estado de conservação, reformas, vista nem pendências. Um preço muito abaixo do esperado pode refletir justamente isso.';
  const cautionText = v.caveats.length ? v.caveats.join(' ') : v.status === 'PRECO_JUSTO' ? '' : generic;
  const caution = cautionText ? `<p class="sig">${v.status === 'PRECO_JUSTO' ? '' : 'Antes de decidir: '}${esc(cautionText)}</p>` : '';
  const z = `${v.z < 0 ? '−' : '+'}${num(Math.abs(v.z), 1)}`;
  const ariaChart = `Cascata de contribuições: parte de ${brl(v.baseline)} para um imóvel médio e chega a ${brl(v.fair)} de valor justo. A mesma informação está na tabela abaixo.`;

  return `
    <div class="dr-body ${s.cls}">
      <section class="hero" aria-label="Veredito">
        <div class="hero-num">${v.status === 'PRECO_JUSTO' ? pctSigned(v.anomaly, 1) : pctSigned(v.anomaly)}</div>
        <div class="hero-cap">${HERO_CAP[v.status]}</div>
      </section>

      <section class="trio" aria-label="Preços">
        <div><div class="price-lbl">Preço anunciado</div><div class="price-val">${brl(v.asking)}<small>${suf}</small></div></div>
        <div><div class="price-lbl">Valor justo (IA)</div><div class="price-val is-fair">${brl(v.fair)}<small>${suf}</small></div></div>
        <div><div class="price-lbl">Faixa provável (80%)</div><div class="price-val is-fair" style="font-size:16px">${lo != null ? `${brl(lo)} a ${brl(hi)}` : '—'}</div></div>
      </section>

      <section>
        ${gaugeHtml(v.anomaly, th, { large: true })}
        ${gaugeKeyHtml(th)}
        <p class="sig">Significância estatística <b>${esc(v.significance)}</b> (resíduo normalizado <b>${z}</b>) · Índice de oportunidade <b>${v.score}</b> de 100</p>
        ${caution}
      </section>

      ${issues.length ? `<div class="callout" role="note"><ul>${issues.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}

      <section class="sec">
        <h3>Por que o valor justo é este</h3>
        ${sentences || '<p class="prose">Sem texto explicativo para esta análise.</p>'}
      </section>

      <section class="sec">
        <h3>O que sobe e o que baixa o valor do m²</h3>
        <p class="sub">Partimos de um imóvel médio do mercado (${brl(v.baseline)}${suf}). Cada barra mostra quanto um fator desloca o valor justo deste imóvel.</p>
        <div class="chart-legend">
          <span><i class="sw" style="--c:var(--up)"></i>Eleva o valor justo</span>
          <span><i class="sw" style="--c:var(--down)"></i>Reduz o valor justo</span>
        </div>
        <div class="chart-wrap" id="chart-wrap"><canvas role="img" aria-label="${esc(ariaChart)}"></canvas></div>
        <div id="chart-table" hidden>${tableHtml(v)}</div>
        <div class="chart-tools">
          <small>${esc(v.note ?? '')}</small>
          <button type="button" class="btn btn-sm" data-act="toggle-table" aria-pressed="false">Ver como tabela</button>
        </div>
      </section>

      <section class="sec">
        <h3>Preço por m²</h3>
        <p class="sub">${v.ctx.asking_vs_neighborhood_pct != null ? `O anúncio pede ${pct(v.ctx.asking_vs_neighborhood_pct)} ${v.ctx.asking_vs_neighborhood_pct < 0 ? 'abaixo' : 'acima'} da média de ${esc(v.bairro)}, mas a média do bairro não considera as características deste imóvel.` : 'Comparativo do m² anunciado com o estimado pelo modelo.'}</p>
        ${barsHtml(v)}
      </section>

      <section class="sec"><h3>Dados do imóvel</h3>${factsHtml(v)}</section>
    </div>

    <footer class="dr-foot">
      <span>Modelo ${esc(v.modelVersion ?? '')}${v.analyzedAt ? ` · analisado em ${fmtDate(v.analyzedAt)}` : ''}</span>
      <span>
        ${v.id && !v.adHoc ? `<button type="button" class="btn btn-sm btn-ghost" data-act="copy">${ico('link')} Copiar link</button>` : ''}
        ${v.url ? `<a class="btn btn-sm" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Ver anúncio original</a>` : ''}
      </span>
    </footer>`;
}

// ------------------------------------------------------------------ ciclo de vida
function destroyChart() {
  chart?.destroy();
  chart = null;
}

function paintChart() {
  destroyChart();
  const canvas = $('canvas', $('#drawer'));
  if (!canvas || !current?.shap.length) return;
  canvas.parentElement.style.height = `${chartHeight(current)}px`;
  chart = drawWaterfall(canvas, current, cssVar('--c', $('.dr-body', $('#drawer'))));
}

function shell(inner) {
  const dlg = $('#drawer');
  dlg.innerHTML = inner;
  openDialog(dlg);
  dlg.querySelector('[data-act="close"]')?.focus();
}

export function openView(v) {
  current = v;
  shell(head(v) + bodyHtml(v));
  paintChart();
}

export async function openProperty(id) {
  current = null;
  shell(`
    <header class="dr-head"><div><h2 id="drawer-title">Carregando análise…</h2><p>${esc(id)}</p></div>
      <button type="button" class="btn icon-btn" data-act="close" aria-label="Fechar">${ico('x', 18)}</button></header>
    <div class="dr-body"><p class="sub" role="status">Buscando a decomposição do preço.</p></div>`);
  try {
    const v = viewFromProperty(await api.property(id));
    if (!$('#drawer').open) return; // fechou enquanto carregava
    openView(v);
  } catch (e) {
    if (!$('#drawer').open) return;
    $('#drawer .dr-body').innerHTML = `<div class="empty" role="alert"><h3>Não foi possível abrir este imóvel</h3><p>${esc(e.message)}</p></div>`;
  }
}

export function closeDrawer() {
  const dlg = $('#drawer');
  if (dlg.open) dlg.close();
}

export function initDrawer() {
  const dlg = $('#drawer');
  initDialog(dlg);
  dlg.addEventListener('close', () => {
    destroyChart();
    current = null;
    if (/^#\/imovel\//.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
  });
  dlg.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'close') dlg.close();
    if (btn.dataset.act === 'toggle-table') {
      const showTable = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(showTable));
      btn.textContent = showTable ? 'Ver gráfico' : 'Ver como tabela';
      $('#chart-wrap').hidden = showTable;
      $('#chart-table').hidden = !showTable;
      if (!showTable) chart?.resize();
    }
    if (btn.dataset.act === 'copy') {
      try {
        await navigator.clipboard.writeText(location.href);
        toast('Link copiado.');
      } catch {
        toast('Não foi possível copiar. Copie o endereço da barra do navegador.');
      }
    }
  });
  on('theme', () => current && dlg.open && paintChart());
}
