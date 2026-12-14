/** Ponte entre o store (imóveis/análises) e o motor de IA. */
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';

const strip = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** Imóvel do store (propertyView) -> corpo aceito por POST /v1/audit do motor. */
export function engineItemFromProperty(p, metricas) {
  return strip({
    property_id: p.id,
    finalidade: p.finalidade,
    tipo_imovel: p.tipo_imovel,
    bairro: p.bairro.nome,
    latitude: p.latitude,
    longitude: p.longitude,
    area_util: p.area_util,
    quartos: p.quartos ?? 0,
    suites: p.suites ?? 0,
    banheiros: p.banheiros ?? undefined,
    vagas_garagem: p.vagas_garagem ?? 0,
    andar: p.andar ?? undefined,
    tem_elevador: p.tem_elevador ?? undefined,
    idade_predio: p.idade_predio ?? undefined,
    taxa_condominio: p.taxa_condominio ?? 0,
    preco_anunciado: p.preco_anunciado,
    // média histórica do bairro (tabela bairros_metricas) para o texto e o comparativo da explicação
    contexto_bairro: metricas?.preco_m2_medio
      ? { preco_m2_medio: metricas.preco_m2_medio, condominio_m2_medio: metricas.condominio_m2_medio ?? undefined }
      : undefined,
  });
}

/** Corpo validado de uma auditoria avulsa -> corpo do motor. Sem coordenadas, usa o centro do bairro. */
export async function engineItemFromInput(store, input, slug) {
  let { latitude, longitude } = input;
  let bairroNome = input.bairro;
  if (slug) {
    const b = await store.getBairro(slug);
    bairroNome = b.nome;
    if (latitude == null) ({ latitude, longitude } = b);
  }
  const fin = input.finalidade;
  const metricas = slug ? await store.getBairroMetricas(slug, fin) : null;
  return strip({
    property_id: input.property_id,
    finalidade: fin,
    tipo_imovel: input.tipo ?? input.tipo_imovel ?? 'apartamento',
    bairro: bairroNome,
    latitude,
    longitude,
    area_util: input.area_util,
    quartos: input.quartos,
    suites: input.suites,
    banheiros: input.banheiros,
    vagas_garagem: input.vagas_garagem,
    andar: input.andar,
    tem_elevador: input.tem_elevador,
    idade_predio: input.idade_predio,
    taxa_condominio: input.taxa_condominio,
    preco_anunciado: input.asking_price ?? input.preco_anunciado,
    contexto_bairro: metricas?.preco_m2_medio ? { preco_m2_medio: metricas.preco_m2_medio } : undefined,
  });
}

/** Audita imóveis já gravados e salva o resultado. Confere o property_id devolvido: nunca liga análise ao imóvel errado. */
export async function auditProperties({ store, engine }, props) {
  if (!props.length) return [];
  const items = await Promise.all(props.map(async (p) => engineItemFromProperty(p, await store.getBairroMetricas(p.bairro.slug, p.finalidade))));
  const results = await engine.auditMany(items);
  if (results.length !== props.length) throw new Error(`motor devolveu ${results.length} resultados para ${props.length} imóveis`);
  for (let i = 0; i < props.length; i++) {
    if (results[i].property_id !== props[i].id) throw new Error(`ordem inconsistente: esperado ${props[i].id}, veio ${results[i].property_id}`);
    await store.saveAudit(props[i].id, results[i]);
  }
  return results;
}

/**
 * Audita todos os imóveis sem análise. Um registro inválido (400 do motor) é isolado e pulado,
 * senão ele voltaria na próxima rodada e travaria a fila. Indisponibilidade do motor interrompe e propaga.
 */
export async function auditPending(deps, { batch = config.auditBatchSize, max = Infinity } = {}) {
  const skipped = new Set();
  let done = 0;
  while (done < max) {
    const todo = (await deps.store.listUnaudited(batch + skipped.size)).filter((p) => !skipped.has(p.id)).slice(0, batch);
    if (!todo.length) break;
    try {
      await auditProperties(deps, todo);
      done += todo.length;
    } catch (e) {
      if (!(e instanceof AppError) || e.code !== 'VALIDATION_ERROR') throw e;
      for (const p of todo) {
        try {
          await auditProperties(deps, [p]);
          done += 1;
        } catch (e2) {
          if (!(e2 instanceof AppError) || e2.code !== 'VALIDATION_ERROR') throw e2;
          skipped.add(p.id);
          console.warn(`[audit] ${p.id} ignorado: ${e2.message}`);
        }
      }
    }
  }
  return { audited: done, skipped: [...skipped] };
}

export const reauditState = { running: false, startedAt: null, finishedAt: null, done: 0, error: null };

/** Reaudita todos os imóveis com o modelo atual (rode depois de retreinar). Executa em segundo plano. */
export function startReaudit(deps, { batch = config.auditBatchSize } = {}) {
  if (reauditState.running) return false;
  Object.assign(reauditState, { running: true, startedAt: new Date().toISOString(), finishedAt: null, done: 0, error: null });
  (async () => {
    try {
      let afterId = '';
      for (;;) {
        const rows = await deps.store.listForAudit({ afterId, limit: batch });
        if (!rows.length) break;
        await auditProperties(deps, rows);
        reauditState.done += rows.length;
        afterId = rows[rows.length - 1].id;
      }
    } catch (e) {
      reauditState.error = e.message;
      console.error('[reaudit] falhou:', e);
    } finally {
      reauditState.running = false;
      reauditState.finishedAt = new Date().toISOString();
    }
  })();
  return true;
}
