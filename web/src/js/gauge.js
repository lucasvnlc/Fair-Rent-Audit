// Medidor de faixa justa: o centro é o valor justo estimado, a faixa cinza é a zona de "preço justo"
// (±limite de anomalia) e a bolinha mostra onde o preço anunciado cai. Cor = estado (via --c do ancestral).
import { anomalyPhrase, pct } from './format.js';
import { esc } from './dom.js';

export const GAUGE_RANGE = 30; // % em cada lado; além disso a bolinha encosta na borda

export function gaugeHtml(anomalyPct, threshold = 10, { large = false } = {}) {
  const at = (p) => 50 + (p / GAUGE_RANGE) * 50;
  const clamped = Math.max(-GAUGE_RANGE, Math.min(GAUGE_RANGE, anomalyPct));
  const mark = Math.max(3, Math.min(97, at(clamped)));
  const bandLeft = at(-threshold);
  const bandWidth = at(threshold) - at(-threshold);
  const ticks = [-20, 20].map((p) => `<span class="g-tick" style="left:${at(p)}%"></span>`).join('');
  const label = `Preço anunciado ${anomalyPhrase(anomalyPct, threshold)}`;
  return `
    <div class="gauge${large ? ' is-lg' : ''}" role="img" aria-label="${esc(label)}">
      <span class="g-track"></span>
      <span class="g-band" style="left:${bandLeft}%;width:${bandWidth}%"></span>
      ${ticks}
      <span class="g-zero"></span>
      <span class="g-mark" style="left:${mark}%"></span>
    </div>
    <div class="g-scale" aria-hidden="true"><span>−${GAUGE_RANGE}%</span><span>valor justo</span><span>+${GAUGE_RANGE}%</span></div>`;
}

/** Legenda do medidor grande (gaveta). */
export function gaugeKeyHtml(threshold = 10) {
  return `
    <div class="g-key">
      <span><i class="k-band"></i>Faixa de preço justo (±${pct(threshold)})</span>
      <span><i class="k-zero"></i>Valor justo estimado</span>
      <span><i class="k-tick"></i>±20%</span>
    </div>`;
}
