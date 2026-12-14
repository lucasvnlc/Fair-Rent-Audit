/** Carrega db/seed/*.json no PostgreSQL (bairros, métricas históricas e anúncios sintéticos). Idempotente. */
import fs from 'node:fs/promises';
import path from 'node:path';

const read = async (dir, f) => JSON.parse(await fs.readFile(path.join(dir, f), 'utf-8'));

export async function seedPostgres(store, seedDir, { force = false } = {}) {
  const { rows } = await store.q('SELECT count(*)::int AS n FROM imoveis');
  if (rows[0].n > 0 && !force) return { seeded: false, imoveis: rows[0].n };

  const [bairros, metricas, imoveis] = await Promise.all([
    read(seedDir, 'bairros.json'), read(seedDir, 'bairros_metricas.json'), read(seedDir, 'imoveis.json'),
  ]);

  const client = await store.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO bairros (slug, nome, cidade, uf, centro, raio_m)
       SELECT x.slug, x.nome, x.cidade, x.uf, ST_SetSRID(ST_MakePoint(x.longitude, x.latitude), 4326)::geography, x.raio_m
         FROM jsonb_to_recordset($1::jsonb) AS x(slug text, nome text, cidade text, uf text, latitude float8, longitude float8, raio_m int)
       ON CONFLICT (slug) DO NOTHING`,
      [JSON.stringify(bairros)],
    );
    await client.query(
      `INSERT INTO bairros_metricas (bairro_id, finalidade, referencia, preco_m2_medio, condominio_m2_medio, n_anuncios)
       SELECT b.id, x.finalidade::finalidade_t, x.referencia, x.preco_m2_medio, x.condominio_m2_medio, x.n_anuncios
         FROM jsonb_to_recordset($1::jsonb) AS x(bairro_slug text, finalidade text, referencia date, preco_m2_medio numeric,
                                                 condominio_m2_medio numeric, n_anuncios int)
         JOIN bairros b ON b.slug = x.bairro_slug
       ON CONFLICT (bairro_id, finalidade, referencia) DO NOTHING`,
      [JSON.stringify(metricas)],
    );
    await client.query(
      `INSERT INTO imoveis (id, titulo, finalidade, tipo_imovel, bairro_id, endereco, latitude, longitude, area_util, quartos, suites,
                            banheiros, vagas_garagem, andar, tem_elevador, idade_predio, taxa_condominio, preco_anunciado, url_anuncio, anunciado_em)
       SELECT x.id, x.titulo, x.finalidade::finalidade_t, x.tipo_imovel::tipo_imovel_t, b.id, x.endereco, x.latitude, x.longitude, x.area_util,
              x.quartos, x.suites, x.banheiros, x.vagas_garagem, x.andar, x.tem_elevador, x.idade_predio, x.taxa_condominio,
              x.preco_anunciado, x.url_anuncio, x.anunciado_em
         FROM jsonb_to_recordset($1::jsonb) AS x(id text, titulo text, finalidade text, tipo_imovel text, bairro_slug text, endereco text,
              latitude float8, longitude float8, area_util numeric, quartos smallint, suites smallint, banheiros smallint,
              vagas_garagem smallint, andar smallint, tem_elevador boolean, idade_predio smallint, taxa_condominio numeric,
              preco_anunciado numeric, url_anuncio text, anunciado_em date)
         JOIN bairros b ON b.slug = x.bairro_slug
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(imoveis)],
    );
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  await store.reloadBairros();
  return { seeded: true, bairros: bairros.length, metricas: metricas.length, imoveis: imoveis.length };
}
