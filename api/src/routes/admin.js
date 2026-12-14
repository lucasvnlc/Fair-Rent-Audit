import { Router } from 'express';
import { conflict, wrap } from '../lib/errors.js';
import { runAlerts } from '../services/alerts.js';
import { auditPending, reauditState, startReaudit } from '../services/audit.js';
import { seedPostgres } from '../services/seed.js';
import { config } from '../config.js';

/** Operação da plataforma. O app monta este roteador depois de `requireAdmin` (papel admin ou X-Admin-Key). */
export function adminRouter(deps) {
  const { store } = deps;
  const r = Router();

  // Reaudita todos os imóveis com o modelo atual (rode depois de retreinar). Segundo plano; consulte com GET.
  r.post('/reaudit', (_req, res) => {
    if (!startReaudit(deps)) throw conflict('Já existe uma reauditoria em andamento');
    res.status(202).json(reauditState);
  });
  r.get('/reaudit', (_req, res) => res.json(reauditState));

  // Audita só quem ainda não tem análise.
  r.post('/audit-pending', wrap(async (_req, res) => {
    res.json(await auditPending(deps));
  }));

  r.post('/run-alerts', wrap(async (_req, res) => {
    res.json(await runAlerts(store));
  }));

  // Recarrega os dados de demonstração (só Postgres; idempotente, não duplica).
  r.post('/seed', wrap(async (_req, res) => {
    if (store.kind !== 'postgres') return res.json({ seeded: false, reason: 'Modo em memória: já carrega db/seed a cada início.' });
    return res.json(await seedPostgres(store, config.seedDir));
  }));

  return r;
}
