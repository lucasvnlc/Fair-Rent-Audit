// Formatação pt-BR e rótulos de status. Sem dependências.

const nf = (d) => new Intl.NumberFormat('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const NF0 = nf(0);
const NF1 = nf(1);
const NF2 = nf(2);

export const num = (x, d = 0) => (d === 0 ? NF0 : d === 1 ? NF1 : NF2).format(x);

export const suffixOf = (fin) => (fin === 'aluguel' ? '/mês' : '');

/** R$ 688.000 */
export const brl = (x) => `R$ ${NF0.format(Math.round(x))}`;

/** R$ 688 mil, R$ 1,25 mi: para eixos e rótulos curtos. */
export function brlCompact(x) {
  const v = Math.abs(x);
  const sign = x < 0 ? '−' : '';
  if (v >= 1_000_000) return `${sign}R$ ${nf(v >= 10_000_000 ? 1 : 2).format(v / 1_000_000)} mi`;
  if (v >= 10_000) return `${sign}R$ ${nf(v >= 100_000 ? 0 : 1).format(v / 1000)} mil`;
  return `${sign}R$ ${NF0.format(Math.round(v))}`;
}

/** +R$ 230 mil / −R$ 98 mil */
export const brlSigned = (x) => `${x >= 0 ? '+' : '−'}${brlCompact(Math.abs(x))}`;

/** 21% (sem sinal) */
export const pct = (x, d = 0) => `${nf(d).format(Math.abs(x))}%`;

/** +32,4% / −11,3% (usa o sinal de menos tipográfico) */
export const pctSigned = (x, d = 0) => `${x >= 0 ? '+' : '−'}${nf(d).format(Math.abs(x))}%`;

export const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
};

export const STATUS = {
  SUBAVALIADO: { cls: 's-under', label: 'Oportunidade', plural: 'Oportunidades', side: 'abaixo do mercado' },
  PRECO_JUSTO: { cls: 's-fair', label: 'Preço justo', plural: 'Preço justo', side: '' },
  SUPERAVALIADO: { cls: 's-over', label: 'Superavaliado', plural: 'Superavaliados', side: 'acima do mercado' },
};

export const FIN_LABEL = { venda: 'Venda', aluguel: 'Aluguel' };
export const TIPO_LABEL = { apartamento: 'Apartamento', casa: 'Casa' };

/** "21% abaixo do valor justo" — texto para leitores de tela e legendas. */
export function anomalyPhrase(anomalyPct, threshold = 10) {
  if (Math.abs(anomalyPct) < 0.05) return 'igual ao valor justo estimado';
  const way = anomalyPct < 0 ? 'abaixo' : 'acima';
  return `${pct(anomalyPct, Math.abs(anomalyPct) < 10 ? 1 : 0)} ${way} do valor justo estimado${
    Math.abs(anomalyPct) < threshold ? ' (dentro da faixa de preço justo)' : ''
  }`;
}
