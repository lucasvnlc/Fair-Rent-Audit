import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../lib/auth.js';
import { conflict, notFound, wrap } from '../lib/errors.js';
import { parseFilters } from '../lib/filters.js';
import { toAlertEvent, toSavedQuery } from '../lib/serialize.js';
import { idParam, normalizeFilters, parse, savedQueryCreateSchema, savedQueryPatchSchema } from '../lib/validate.js';
import { evaluateAlert } from '../services/alerts.js';

const MAX_SAVED = 25;
const eventIdParam = z.coerce.number().int().positive();

/** Consultas salvas e alertas de oportunidade (exigem login). */
export function meRouter({ store }) {
  const r = Router();
  r.use(['/saved-queries', '/alerts'], requireAuth, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  async function nameResolver() {
    const bairros = await store.listBairros();
    return (slug) => bairros.find((b) => b.slug === slug)?.nome ?? slug;
  }

  async function present(userId) {
    const [queries, alerts, unseen, nameOf] = await Promise.all([
      store.listSavedSearches(userId),
      store.listAlerts(userId),
      store.listAlertEvents(userId, { unseenOnly: true, limit: 1000 }),
      nameResolver(),
    ]);
    const alertOf = new Map(alerts.map((a) => [a.consulta_id, a]));
    const unreadOf = new Map();
    for (const e of unseen) unreadOf.set(e.alerta_id, (unreadOf.get(e.alerta_id) ?? 0) + 1);
    return queries.map((c) => {
      const alert = alertOf.get(c.id);
      return toSavedQuery(c, { alert, unread: alert ? unreadOf.get(alert.id) ?? 0 : 0, nameOf });
    });
  }

  // ------------------------------------------------------------ consultas salvas
  r.get('/saved-queries', wrap(async (req, res) => {
    res.json({ items: await present(req.user.id) });
  }));

  r.post('/saved-queries', wrap(async (req, res) => {
    const d = parse(savedQueryCreateSchema, req.body);
    const filtros = await normalizeFilters(store, parseFilters(d.filters));
    if ((await store.listSavedSearches(req.user.id)).length >= MAX_SAVED) throw conflict(`Limite de ${MAX_SAVED} buscas salvas atingido`);
    const saved = await store.createSavedSearch({ usuario_id: req.user.id, nome: d.name, filtros });
    if (d.alert_enabled) {
      const alert = await store.createAlert({ usuario_id: req.user.id, consulta_id: saved.id, desconto_min_pct: d.alert_min_discount_pct });
      await evaluateAlert(store, alert); // já mostra as oportunidades que existem hoje
    }
    const item = (await present(req.user.id)).find((q) => q.id === saved.id);
    res.status(201).json(item);
  }));

  r.patch('/saved-queries/:id', wrap(async (req, res) => {
    const id = parse(idParam, req.params.id);
    const d = parse(savedQueryPatchSchema, req.body);
    const query = await store.getSavedSearch(id);
    if (!query || query.usuario_id !== req.user.id) throw notFound('Busca não encontrada');
    const existing = (await store.listAlerts(req.user.id)).find((a) => a.consulta_id === id);
    if (existing) {
      await store.updateAlert(req.user.id, existing.id, { ativo: d.alert_enabled, desconto_min_pct: d.alert_min_discount_pct });
    } else if (d.alert_enabled) {
      const alert = await store.createAlert({ usuario_id: req.user.id, consulta_id: id, desconto_min_pct: d.alert_min_discount_pct ?? 15 });
      await evaluateAlert(store, alert);
    }
    res.json((await present(req.user.id)).find((q) => q.id === id));
  }));

  r.delete('/saved-queries/:id', wrap(async (req, res) => {
    const id = parse(idParam, req.params.id);
    if (!(await store.deleteSavedSearch(req.user.id, id))) throw notFound('Busca não encontrada');
    res.status(204).end();
  }));

  // ------------------------------------------------------------ alertas (eventos)
  r.get('/alerts', wrap(async (req, res) => {
    const unreadOnly = req.query.unread === 'true';
    const [events, alerts, unseen] = await Promise.all([
      store.listAlertEvents(req.user.id, { unseenOnly: unreadOnly, limit: 50 }),
      store.listAlerts(req.user.id),
      store.listAlertEvents(req.user.id, { unseenOnly: true, limit: 1000 }),
    ]);
    const alertOf = new Map(alerts.map((a) => [a.id, a]));
    res.json({
      items: events.map((e) => toAlertEvent(e, { consultaId: alertOf.get(e.alerta_id)?.consulta_id, consultaNome: alertOf.get(e.alerta_id)?.consulta_nome })),
      unread: unseen.length,
    });
  }));

  r.post('/alerts/read-all', wrap(async (req, res) => {
    res.json({ updated: await store.markEventsSeen(req.user.id, null) });
  }));

  r.post('/alerts/:id/read', wrap(async (req, res) => {
    const id = parse(eventIdParam, req.params.id);
    if (!(await store.markEventsSeen(req.user.id, [id]))) throw notFound('Alerta não encontrado');
    res.status(204).end();
  }));

  return r;
}
