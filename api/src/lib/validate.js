import { z } from 'zod';
import { badRequest } from './errors.js';
import { FINALIDADES, TIPOS } from './filters.js';

export const parse = (schema, data) => schema.parse(data);

const empty = (v) => v === '' || v === null || v === undefined;
const opt = (schema) => z.preprocess((v) => (empty(v) ? undefined : v), schema.optional());
const dflt = (schema, d) => z.preprocess((v) => (empty(v) ? undefined : v), schema.default(d));
const bool = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());

export function slugify(text) {
  return String(text ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Aceita nome ("Vila Mariana") ou slug ("vila-mariana") e devolve o slug do bairro cadastrado. */
export async function resolveBairroSlug(store, value) {
  const slug = slugify(value);
  const bairros = await store.listBairros();
  const hit = bairros.find((b) => b.slug === slug);
  if (!hit) throw badRequest(`Bairro desconhecido: ${value}`);
  return hit.slug;
}

/** Normaliza o bairro de um filtro já validado (nome -> slug). */
export async function normalizeFilters(store, f) {
  return f.bairro ? { ...f, bairro: await resolveBairroSlug(store, f.bairro) } : f;
}

// ------------------------------------------------------------------ auditoria
// Entrada de POST /api/v1/audit-property. Dois modos:
//   { property_id: "IMV-1000" }                       -> auditoria de um imóvel já cadastrado
//   { finalidade, tipo, area_util, asking_price, ... } -> auditoria avulsa de um anúncio qualquer
const auditBase = z.object({
  finalidade: dflt(z.enum(FINALIDADES), 'venda'),
  tipo: opt(z.enum(TIPOS)),
  tipo_imovel: opt(z.enum(TIPOS)),
  bairro: opt(z.string().trim().min(1).max(80)),
  latitude: opt(z.coerce.number().min(-90).max(90)),
  longitude: opt(z.coerce.number().min(-180).max(180)),
  area_util: z.coerce.number().gt(10).max(5000),
  quartos: dflt(z.coerce.number().int().min(0).max(20), 0),
  suites: dflt(z.coerce.number().int().min(0).max(20), 0),
  banheiros: opt(z.coerce.number().int().min(0).max(20)),
  vagas_garagem: dflt(z.coerce.number().int().min(0).max(20), 0),
  andar: opt(z.coerce.number().int().min(0).max(120)),
  tem_elevador: opt(bool),
  idade_predio: opt(z.coerce.number().min(0).max(150)),
  taxa_condominio: dflt(z.coerce.number().min(0).max(100_000), 0),
  asking_price: opt(z.coerce.number().gt(0).max(1e10)),
  preco_anunciado: opt(z.coerce.number().gt(0).max(1e10)),
  listing_url: opt(z.string().trim().url().max(500)),
  property_id: opt(z.string().trim().max(40)),
});

export const auditAdHocSchema = auditBase.superRefine((d, ctx) => {
  if (d.asking_price == null && d.preco_anunciado == null) {
    ctx.addIssue({ code: 'custom', path: ['asking_price'], message: 'Informe o preço anunciado' });
  }
  if (!d.bairro && (d.latitude == null || d.longitude == null)) {
    ctx.addIssue({ code: 'custom', path: ['bairro'], message: 'Informe o bairro ou latitude e longitude' });
  }
  if ((d.latitude == null) !== (d.longitude == null)) {
    ctx.addIssue({ code: 'custom', path: ['latitude'], message: 'latitude e longitude devem ser informadas juntas' });
  }
  if (d.suites > d.quartos && d.quartos > 0) {
    ctx.addIssue({ code: 'custom', path: ['suites'], message: 'Suítes não podem ser mais que os quartos' });
  }
});

export const storedAuditSchema = z.object({ property_id: z.string().trim().regex(/^IMV-\d{1,12}$/i, 'ID inválido (ex.: IMV-1000)') });

export const auditBatchSchema = z.object({ items: z.array(auditAdHocSchema).min(1).max(200) });

export const propertyIdParam = z.string().trim().regex(/^IMV-\d{1,12}$/i, 'ID inválido (ex.: IMV-1000)').transform((s) => s.toUpperCase());
export const idParam = z.string().uuid('ID inválido');
export const urlQuery = z.object({ url: z.string().trim().url('Informe um link válido (começando com https://)').max(800) });
export const finalidadeQuery = z.object({ finalidade: dflt(z.enum(FINALIDADES), 'venda') });

// ------------------------------------------------------------------ contas
export const registerSchema = z.object({
  nome: z.string().trim().min(2, 'Informe seu nome').max(80),
  email: z.string().trim().toLowerCase().email('E-mail inválido').max(160),
  senha: z.string().min(8, 'A senha precisa de pelo menos 8 caracteres').max(128),
});
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('E-mail inválido').max(160),
  senha: z.string().min(1, 'Informe a senha').max(128),
});

// ------------------------------------------------------------------ consultas salvas e alertas
export const savedQueryCreateSchema = z.object({
  name: z.string().trim().min(1, 'Dê um nome à busca').max(80),
  filters: z.record(z.any()).default({}),
  alert_enabled: z.boolean().default(false),
  alert_min_discount_pct: z.coerce.number().min(5).max(80).default(15),
});
export const savedQueryPatchSchema = z.object({
  alert_enabled: z.boolean().optional(),
  alert_min_discount_pct: z.coerce.number().min(5).max(80).optional(),
});
