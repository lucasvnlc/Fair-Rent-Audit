import { z } from 'zod';

export const FINALIDADES = ['venda', 'aluguel'];
export const TIPOS = ['apartamento', 'casa'];
export const STATUSES = ['SUBAVALIADO', 'PRECO_JUSTO', 'SUPERAVALIADO'];
export const SORTS = ['oportunidade', 'desconto', 'sobrepreco', 'preco_asc', 'preco_desc', 'm2_asc', 'area_desc', 'recentes'];

const empty = (v) => v === '' || v === null || v === undefined;
const opt = (schema) => z.preprocess((v) => (empty(v) ? undefined : v), schema.optional());

export const filtersSchema = z
  .object({
    finalidade: z.preprocess((v) => (empty(v) ? undefined : v), z.enum(FINALIDADES).default('venda')),
    bairro: opt(z.string().trim().min(1).max(80)),
    lat: opt(z.coerce.number().min(-90).max(90)),
    lon: opt(z.coerce.number().min(-180).max(180)),
    raio_km: opt(z.coerce.number().min(0).max(50)),
    tipo: opt(z.enum(TIPOS)),
    area_min: opt(z.coerce.number().min(0)),
    area_max: opt(z.coerce.number().min(0)),
    quartos_min: opt(z.coerce.number().int().min(0).max(10)),
    vagas_min: opt(z.coerce.number().int().min(0).max(10)),
    preco_min: opt(z.coerce.number().min(0)),
    preco_max: opt(z.coerce.number().min(0)),
    score_min: opt(z.coerce.number().min(0).max(100)),
    status: z.preprocess(
      (v) => (empty(v) ? undefined : Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim().toUpperCase())),
      z.array(z.enum(STATUSES)).optional(),
    ),
    sort: z.preprocess((v) => (empty(v) ? undefined : v), z.enum(SORTS).default('oportunidade')),
  })
  .superRefine((f, ctx) => {
    if (f.area_min != null && f.area_max != null && f.area_min > f.area_max) {
      ctx.addIssue({ code: 'custom', path: ['area_min'], message: 'area_min não pode ser maior que area_max' });
    }
    if ((f.lat == null) !== (f.lon == null)) {
      ctx.addIssue({ code: 'custom', path: ['lat'], message: 'lat e lon devem ser informados juntos' });
    }
    if (f.raio_km > 0 && f.lat == null && !f.bairro) {
      ctx.addIssue({ code: 'custom', path: ['raio_km'], message: 'raio_km requer bairro ou lat/lon' });
    }
  });

export const pageSchema = z.object({
  page: z.preprocess((v) => (empty(v) ? undefined : v), z.coerce.number().int().min(1).default(1)),
  limit: z.preprocess((v) => (empty(v) ? undefined : v), z.coerce.number().int().min(1).max(100).default(24)),
});

/** Remove chaves indefinidas para persistir/comparar filtros de forma estável. */
export const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// O frontend envia `lng`; internamente usamos `lon` (como lat/lon do store). Aceita os dois.
const aliasLng = (q = {}) => (q.lng !== undefined && q.lon === undefined ? { ...q, lon: q.lng } : q);
export const parseFilters = (q) => clean(filtersSchema.parse(aliasLng(q)));
export const parsePage = (q) => pageSchema.parse(q ?? {});
