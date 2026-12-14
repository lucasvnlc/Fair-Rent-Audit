/** Alertas de oportunidade: consultas salvas com alerta ligado geram eventos quando surge um anúncio abaixo do mercado. */
import { config } from '../config.js';

const BACKFILL_LIMIT = 10;

async function notify(events) {
  if (!config.alertWebhookUrl || !events.length) return;
  try {
    // Sem dados pessoais no payload: só ids e o desconto.
    await fetch(config.alertWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'opportunity', items: events }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) {
    console.warn('[alertas] webhook falhou:', e.message);
  }
}

/**
 * Avalia um alerta. `since` limita a análises novas desde a última verificação; sem `since`
 * (alerta recém-criado) pega as melhores oportunidades que já existem, no máximo BACKFILL_LIMIT.
 */
export async function evaluateAlert(store, alert, { since } = {}) {
  const query = await store.getSavedSearch(alert.consulta_id);
  if (!query) return [];
  const filters = { ...query.filtros, status: ['SUBAVALIADO'], sort: 'desconto' };
  const { rows } = await store.searchProperties(filters, { page: 1, limit: since ? 100 : BACKFILL_LIMIT, analisadoApos: since });
  const created = [];
  for (const p of rows) {
    const pct = p.audit?.anomaly_percentage;
    if (pct == null || pct > -Number(alert.desconto_min_pct)) continue;
    if (await store.recordAlertEvent({ alerta_id: alert.id, imovel_id: p.id, anomalia_pct: pct })) {
      created.push({ alert_id: alert.id, property_id: p.id, anomaly_percentage: pct });
    }
  }
  await store.touchAlert(alert.id, new Date());
  return created;
}

/** Roda todos os alertas ativos (agendado a cada ALERT_INTERVAL_MIN e sob demanda pelo admin). */
export async function runAlerts(store) {
  const alerts = await store.listActiveAlerts();
  const all = [];
  for (const a of alerts) {
    try {
      all.push(...(await evaluateAlert(store, a, { since: a.ultima_verificacao })));
    } catch (e) {
      console.error(`[alertas] alerta ${a.id} falhou:`, e.message);
    }
  }
  await notify(all);
  return { checked: alerts.length, created: all.length };
}
