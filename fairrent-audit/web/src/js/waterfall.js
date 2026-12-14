// Cascata SHAP em Chart.js: parte do imóvel médio do mercado e soma, fator a fator, até o valor justo.
// Eixo horizontal em R$ (não começa em zero, como o waterfall do próprio SHAP); três linhas de referência
// (imóvel médio, valor justo, preço anunciado) distinguem-se por traço e por rótulo, não só por cor.
import { BarController, BarElement, CategoryScale, Chart, LinearScale, Tooltip } from 'chart.js';
import { brl, brlCompact, brlSigned, pctSigned, suffixOf } from './format.js';
import { cssVar } from './theme.js';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip);

const ROW = 34;

function wrap(text, max = 46) {
  const lines = [];
  let line = '';
  for (const w of String(text).split(' ')) {
    if ((line + ' ' + w).trim().length > max) {
      lines.push(line);
      line = w;
    } else {
      line = (line + ' ' + w).trim();
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Passos acumulados da cascata; o último `to` é o valor justo (a API garante soma exata). */
export function waterfallSteps(v) {
  let cum = v.baseline;
  return v.shap.map((s) => {
    const step = { ...s, from: cum, to: cum + s.impact_value };
    cum = step.to;
    return step;
  });
}

export function chartHeight(v) {
  return v.shap.length * ROW + 84;
}

export function drawWaterfall(canvas, v, statusColor) {
  const steps = waterfallSteps(v);
  const suf = suffixOf(v.fin);
  const c = {
    up: cssVar('--up'), down: cssVar('--down'), ink: cssVar('--ink'), ink2: cssVar('--ink-2'),
    muted: cssVar('--muted'), line: cssVar('--line'), surface: cssVar('--surface'), strong: cssVar('--line-strong'),
  };
  const family = getComputedStyle(document.body).fontFamily;
  const fair = steps.length ? steps[steps.length - 1].to : v.fair;

  const xs = [v.baseline, fair, v.asking, ...steps.flatMap((s) => [s.from, s.to])];
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  const span = Math.max(hi - lo, 1);

  const refs = [
    { value: v.baseline, label: `Imóvel médio · ${brlCompact(v.baseline)}`, color: c.muted, dash: [2, 3], row: 0 },
    { value: fair, label: `Valor justo · ${brlCompact(fair)}`, color: c.ink, dash: [], row: 1 },
    { value: v.asking, label: `Anunciado · ${brlCompact(v.asking)}`, color: statusColor || c.ink, dash: [6, 4], row: 2 },
  ];

  const overlay = {
    id: 'waterfallOverlay',
    afterDatasetsDraw(chart) {
      const { ctx, chartArea: a, scales } = chart;
      ctx.save();
      ctx.font = `600 12px ${family}`;
      ctx.textBaseline = 'middle';
      // rótulos de efeito ao lado de cada barra
      chart.getDatasetMeta(0).data.forEach((bar, i) => {
        const s = steps[i];
        const text = `${brlSigned(s.impact_value)} · ${pctSigned(s.impact_pct, 1)}`;
        const w = ctx.measureText(text).width;
        const right = Math.max(bar.x, bar.base);
        const left = Math.min(bar.x, bar.base);
        ctx.fillStyle = c.ink;
        if (right + 8 + w <= a.right) {
          ctx.textAlign = 'left';
          ctx.fillText(text, right + 8, bar.y);
        } else {
          ctx.textAlign = 'right';
          ctx.fillText(text, left - 8, bar.y);
        }
      });
      // linhas de referência
      for (const r of refs) {
        const x = scales.x.getPixelForValue(r.value);
        const ly = a.top - 14 - (2 - r.row) * 17;
        ctx.strokeStyle = r.color;
        ctx.lineWidth = r.row === 1 ? 2 : 1.5;
        ctx.setLineDash(r.dash);
        ctx.beginPath();
        ctx.moveTo(x, ly + 8);
        ctx.lineTo(x, a.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        const w = ctx.measureText(r.label).width;
        const flip = x + 8 + w > chart.width - 4;
        ctx.textAlign = flip ? 'right' : 'left';
        const tx = flip ? x - 6 : x + 6;
        ctx.fillStyle = c.surface;
        ctx.fillRect(flip ? tx - w - 3 : tx - 3, ly - 8, w + 6, 16);
        ctx.fillStyle = r.color === c.muted ? c.ink2 : r.color;
        ctx.fillText(r.label, tx, ly);
      }
      ctx.restore();
    },
  };

  return new Chart(canvas, {
    type: 'bar',
    data: {
      labels: steps.map((s) => s.label),
      datasets: [{
        data: steps.map((s) => [s.from, s.to]),
        backgroundColor: steps.map((s) => (s.impact_value >= 0 ? c.up : c.down)),
        borderRadius: 3,
        borderSkipped: false,
        barPercentage: 0.62,
        categoryPercentage: 1,
      }],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      animation: matchMedia('(prefers-reduced-motion: reduce)').matches ? false : { duration: 350 },
      layout: { padding: { top: 62, right: 8 } },
      scales: {
        x: {
          min: lo - span * 0.1,
          max: hi + span * 0.34, // espaço à direita para os rótulos de efeito
          grid: { color: c.line },
          border: { display: false },
          ticks: { color: c.ink2, font: { family, size: 12 }, maxTicksLimit: 6, callback: (val) => brlCompact(val) },
        },
        y: {
          grid: { display: false },
          border: { color: c.strong },
          ticks: { color: c.ink2, font: { family, size: 12.5 } },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: c.surface,
          titleColor: c.ink,
          bodyColor: c.ink2,
          borderColor: c.strong,
          borderWidth: 1,
          padding: 10,
          displayColors: false,
          titleFont: { family, weight: '700' },
          bodyFont: { family },
          callbacks: {
            title: (items) => items[0].label,
            label: (item) => {
              const s = steps[item.dataIndex];
              return [
                `${s.impact_value >= 0 ? 'Eleva' : 'Reduz'} o valor justo em ${brl(Math.abs(s.impact_value))}${suf} (${pctSigned(s.impact_pct, 1)})`,
                ...wrap(s.description),
              ];
            },
          },
        },
      },
    },
    plugins: [overlay],
  });
}
