// Resumo (contagens + distribuição) e grade de cartões.
import { esc, $ } from './dom.js';
import { FIN_LABEL, STATUS, TIPO_LABEL, brl, num, pct, pctSigned, suffixOf } from './format.js';
import { gaugeHtml } from './gauge.js';
import { glyph, ico } from './icons.js';
import { state } from './state.js';

const ORDER = ['SUBAVALIADO', 'PRECO_JUSTO', 'SUPERAVALIADO'];
const SUMMARY_KEY = { SUBAVALIADO: 'undervalued', PRECO_JUSTO: 'fair', SUPERAVALIADO: 'overvalued' };

export const threshold = () => state.config?.threshold_pct ?? 10;

export function badgeHtml(status, anomalyPct) {
  const s = STATUS[status] ?? STATUS.PRECO_JUSTO;
  // A palavra "abaixo"/"acima" já carrega o sinal; mostramos só o módulo (ex.: "18% abaixo do mercado").
  const detail = status === 'PRECO_JUSTO' ? '' : ` <small>(${pct(anomalyPct)} ${s.side})</small>`;
  return `<span class="badge ${s.cls}">${glyph(status)}${s.label}${detail}</span>`;
}

// ------------------------------------------------------------------ resumo
export function renderSummary() {
  const el = $('#summary');
  const sum = state.summary;
  if (!sum) {
    el.innerHTML = '';
    return;
  }
  const counts = Object.fromEntries(ORDER.map((st) => [st, sum[SUMMARY_KEY[st]] ?? 0]));
  const all = ORDER.reduce((a, st) => a + counts[st], 0);
  const model = state.config?.models?.[state.fin];
  const filtered = state.status.size > 0 && state.status.size < 3;

  const chips = ORDER.map((st) => {
    const s = STATUS[st];
    const share = all ? Math.round((counts[st] / all) * 100) : 0;
    return `<button type="button" class="chip ${s.cls}" data-status="${st}" aria-pressed="${state.status.has(st)}">
      ${glyph(st)}<span class="n">${num(counts[st])}</span>${s.plural}<span class="pc">${share}%</span></button>`;
  }).join('');

  const dist = ORDER.map((st) => `<i class="${STATUS[st].cls}" style="flex-grow:${counts[st]}" title="${STATUS[st].plural}: ${counts[st]}"></i>`).join('');
  const distLabel = ORDER.map((st) => `${counts[st]} ${STATUS[st].plural.toLowerCase()}`).join(', ');

  const note = model
    ? `Erro típico do modelo: ±${num(model.typical_error_pct, 1)}%. Só marcamos como oportunidade ou superavaliado quem passa de ±${pct(threshold())}.`
    : `Só marcamos como oportunidade ou superavaliado quem passa de ±${pct(threshold())} do valor justo.`;

  el.innerHTML = `
    <div class="sum-top">
      <span class="sum-total" aria-live="polite">${num(state.total)} ${state.total === 1 ? 'imóvel' : 'imóveis'}${filtered ? ' no filtro de status' : ' auditados'}</span>
      <span class="sum-note">${esc(note)}</span>
    </div>
    <div class="chips" role="group" aria-label="Filtrar por status">${chips}</div>
    <div class="dist" role="img" aria-label="Distribuição: ${esc(distLabel)}">${dist}</div>`;
}

// ------------------------------------------------------------------ cartões
function specsHtml(p) {
  const a = p.attributes;
  const out = [`<span>${ico('area')}${num(a.area_util)} m²</span>`];
  out.push(`<span>${ico('bed')}${a.quartos} ${a.quartos === 1 ? 'quarto' : 'quartos'}</span>`);
  out.push(`<span>${ico('car')}${a.vagas_garagem} ${a.vagas_garagem === 1 ? 'vaga' : 'vagas'}</span>`);
  if (p.tipo === 'apartamento') {
    out.push(`<span>${ico('building')}${a.andar}º andar${a.tem_elevador ? '' : ', sem elevador'}</span>`);
  }
  return out.join('');
}

export function cardHtml(p) {
  const s = STATUS[p.status] ?? STATUS.PRECO_JUSTO;
  const suf = suffixOf(p.finalidade);
  const [lo, hi] = p.fair_price_interval_80 ?? [];
  return `
  <article class="card ${s.cls}" data-id="${esc(p.property_id)}">
    <div class="card-head">
      ${badgeHtml(p.status, p.anomaly_percentage)}
      <span class="score" title="De 0 a 100: quanto maior, mais abaixo do valor justo o anúncio está.">Índice de oportunidade <b>${p.score_opportunity}</b></span>
    </div>
    <div>
      <h3>${esc(p.titulo ?? `${TIPO_LABEL[p.tipo]} em ${p.neighborhood}`)}</h3>
      <div class="where">${esc(p.neighborhood)} · ${FIN_LABEL[p.finalidade]}</div>
    </div>
    <div class="specs">${specsHtml(p)}</div>
    <div class="prices">
      <div>
        <div class="price-lbl">Preço anunciado</div>
        <div class="price-val">${brl(p.asking_price)}<small>${suf}</small></div>
      </div>
      <div>
        <div class="price-lbl">Valor justo (IA)</div>
        <div class="price-val is-fair">${brl(p.estimated_fair_price)}<small>${suf}</small></div>
        ${lo != null ? `<div class="range-txt">provável: ${brl(lo)} a ${brl(hi)}</div>` : ''}
      </div>
    </div>
    <div>${gaugeHtml(p.anomaly_percentage, threshold())}</div>
    <div class="m2">
      <span>Anunciado <b>${brl(p.price_per_m2_actual)}/m²</b></span>
      <span>Estimado <b>${brl(p.price_per_m2_estimated)}/m²</b></span>
    </div>
    <button type="button" class="btn btn-sm" data-act="explain" aria-label="Ver explicação do preço: ${esc(p.titulo ?? p.property_id)}">Ver explicação do preço</button>
  </article>`;
}

export function renderCards({ append = false } = {}) {
  const host = $('#cards');
  if (!append) host.innerHTML = '';
  if (!state.items.length) {
    host.innerHTML = `
      <div class="empty">
        <h3>Nenhum imóvel com esses filtros</h3>
        <p>Amplie a faixa de área, reduza o número mínimo de quartos ou vagas, ou escolha outro bairro.</p>
        <button type="button" class="btn" data-act="clear">Limpar filtros</button>
      </div>`;
    renderFooter();
    return;
  }
  const start = append ? host.querySelectorAll('.card').length : 0;
  host.insertAdjacentHTML('beforeend', state.items.slice(start).map(cardHtml).join(''));
  renderFooter();
}

export function renderFooter() {
  const el = $('#list-footer');
  const shown = state.items.length;
  if (!shown) {
    el.innerHTML = '';
    return;
  }
  const more = shown < state.total;
  el.innerHTML = `<span>Mostrando ${num(shown)} de ${num(state.total)}</span>${
    more ? '<button type="button" class="btn" data-act="more">Carregar mais</button>' : ''
  }`;
}

export function renderLoadError(err, retry) {
  $('#cards').innerHTML = `
    <div class="empty" role="alert">
      <h3>Não foi possível carregar os imóveis</h3>
      <p>${esc(err.message)}</p>
      <button type="button" class="btn" data-act="retry">Tentar de novo</button>
    </div>`;
  $('#list-footer').innerHTML = '';
  $('#cards').querySelector('[data-act="retry"]').addEventListener('click', retry, { once: true });
}

export const setBusy = (busy) => $('#resultados').setAttribute('aria-busy', String(busy));
