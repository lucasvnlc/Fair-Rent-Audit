import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { AppError, notFound, wrap } from '../lib/errors.js';
import { requireRole } from '../lib/auth.js';
import { auditAdHocSchema, auditBatchSchema, parse, resolveBairroSlug, storedAuditSchema } from '../lib/validate.js';
import { auditProperties, engineItemFromInput } from '../services/audit.js';

export function auditRouter(deps) {
  const { store, engine } = deps;
  const r = Router();

  // Auditar custa CPU (XGBoost + SHAP): limite próprio, bem abaixo do global.
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: config.limits.audit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Muitas auditorias em pouco tempo. Tente novamente em instantes.' } },
  });

  // Se o bairro informado não existir mas houver coordenadas, a localização manda (o motor acha o bairro mais próximo).
  async function slugFor(input) {
    if (!input.bairro) return null;
    try {
      return await resolveBairroSlug(store, input.bairro);
    } catch (e) {
      if (input.latitude != null && e instanceof AppError) return null;
      throw e;
    }
  }

  /**
   * POST /api/v1/audit-property
   *  { "property_id": "IMV-1000" }            -> auditoria de um imóvel cadastrado ("refresh": true reaudita com o modelo atual)
   *  { finalidade, tipo, area_util, ... }     -> auditoria avulsa de qualquer anúncio (não grava nada)
   * Resposta no formato do contrato do produto (+ campos extras: intervalo, baseline, texto, avisos).
   */
  r.post('/audit-property', limiter, wrap(async (req, res) => {
    const body = req.body ?? {};
    if (body.property_id && body.area_util === undefined) {
      const id = parse(storedAuditSchema, body).property_id.toUpperCase();
      let p = await store.getProperty(id);
      if (!p) throw notFound('Imóvel não encontrado');
      if (!p.audit_full || body.refresh === true) {
        await auditProperties(deps, [p]);
        p = await store.getProperty(id);
      }
      return res.json(p.audit_full);
    }
    const input = parse(auditAdHocSchema, body);
    const slug = await slugFor(input);
    const result = await engine.auditOne(await engineItemFromInput(store, input, slug));
    return res.json(result);
  }));

  /** POST /api/v1/audit-batch — contas B2B/admin: até 200 anúncios por chamada, sem gravar. */
  r.post('/audit-batch', limiter, requireRole('b2b', 'admin'), wrap(async (req, res) => {
    const { items } = parse(auditBatchSchema, req.body);
    const payload = await Promise.all(items.map(async (it) => engineItemFromInput(store, it, await slugFor(it))));
    res.json({ items: await engine.auditMany(payload) });
  }));

  return r;
}
