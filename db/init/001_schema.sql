-- FairRent Audit — schema PostgreSQL 16 + PostGIS 3
-- Executado automaticamente pelo container `postgis/postgis` (docker-entrypoint-initdb.d).

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;     -- e-mail case-insensitive

CREATE TYPE finalidade_t       AS ENUM ('venda', 'aluguel');
CREATE TYPE tipo_imovel_t      AS ENUM ('apartamento', 'casa');
CREATE TYPE status_auditoria_t AS ENUM ('SUBAVALIADO', 'PRECO_JUSTO', 'SUPERAVALIADO');
CREATE TYPE papel_t            AS ENUM ('b2c', 'b2b', 'admin');

-- ------------------------------------------------------------------------------------------------
-- Bairros / regiões (centro + raio; troque por polígonos reais ST_Polygon se tiver o shapefile)
-- ------------------------------------------------------------------------------------------------
CREATE TABLE bairros (
    id        serial PRIMARY KEY,
    slug      text   NOT NULL UNIQUE,
    nome      text   NOT NULL,
    cidade    text   NOT NULL DEFAULT 'São Paulo',
    uf        char(2) NOT NULL DEFAULT 'SP',
    centro    geography(Point, 4326) NOT NULL,
    raio_m    integer NOT NULL DEFAULT 1500 CHECK (raio_m > 0)
);
CREATE INDEX bairros_centro_gix ON bairros USING gist (centro);

-- Série histórica do R$/m² médio por bairro e finalidade (uma linha por mês).
CREATE TABLE bairros_metricas (
    id                   bigserial PRIMARY KEY,
    bairro_id            integer      NOT NULL REFERENCES bairros (id) ON DELETE CASCADE,
    finalidade           finalidade_t NOT NULL,
    referencia           date         NOT NULL,                       -- 1º dia do mês
    preco_m2_medio       numeric(12, 2) NOT NULL CHECK (preco_m2_medio > 0),
    condominio_m2_medio  numeric(10, 2),
    n_anuncios           integer      NOT NULL DEFAULT 0,
    UNIQUE (bairro_id, finalidade, referencia)
);
CREATE INDEX bairros_metricas_busca_idx ON bairros_metricas (bairro_id, finalidade, referencia DESC);

-- ------------------------------------------------------------------------------------------------
-- Imóveis anunciados
-- ------------------------------------------------------------------------------------------------
CREATE TABLE imoveis (
    id               text PRIMARY KEY,                                  -- ex.: IMV-1042
    titulo           text         NOT NULL,
    finalidade       finalidade_t NOT NULL,
    tipo_imovel      tipo_imovel_t NOT NULL,
    bairro_id        integer      NOT NULL REFERENCES bairros (id),
    endereco         text,
    latitude         double precision NOT NULL CHECK (latitude  BETWEEN -90  AND 90),
    longitude        double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    geom             geography(Point, 4326)
                     GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography) STORED,
    area_util        numeric(8, 2)  NOT NULL CHECK (area_util > 0),
    quartos          smallint       NOT NULL DEFAULT 0,
    suites           smallint       NOT NULL DEFAULT 0,
    banheiros        smallint,
    vagas_garagem    smallint       NOT NULL DEFAULT 0,
    andar            smallint,
    tem_elevador     boolean,
    idade_predio     smallint,
    taxa_condominio  numeric(10, 2) NOT NULL DEFAULT 0,                 -- R$/mês
    preco_anunciado  numeric(14, 2) NOT NULL CHECK (preco_anunciado > 0), -- R$ (venda) ou R$/mês (aluguel)
    url_anuncio      text UNIQUE,
    anunciado_em     date,
    criado_em        timestamptz    NOT NULL DEFAULT now(),
    atualizado_em    timestamptz    NOT NULL DEFAULT now()
);
CREATE INDEX imoveis_geom_gix        ON imoveis USING gist (geom);        -- ST_DWithin / raio de busca
CREATE INDEX imoveis_filtro_idx      ON imoveis (finalidade, tipo_imovel, bairro_id);
CREATE INDEX imoveis_preco_idx       ON imoveis (finalidade, preco_anunciado);
CREATE INDEX imoveis_area_idx        ON imoveis (finalidade, area_util);

-- ------------------------------------------------------------------------------------------------
-- Auditorias (histórico: cada reprocessamento cria uma linha nova)
-- ------------------------------------------------------------------------------------------------
CREATE TABLE analises_auditoria (
    id                    bigserial PRIMARY KEY,
    imovel_id             text NOT NULL REFERENCES imoveis (id) ON DELETE CASCADE,
    modelo_versao         text NOT NULL,
    preco_justo           numeric(14, 2) NOT NULL,
    preco_m2_real         numeric(12, 2) NOT NULL,
    preco_m2_estimado     numeric(12, 2) NOT NULL,
    anomalia_pct          numeric(7, 2)  NOT NULL,                      -- (anunciado − justo) / justo · 100
    residuo_normalizado   numeric(7, 3)  NOT NULL,                      -- z-score do resíduo (escala log)
    score_oportunidade    smallint       NOT NULL CHECK (score_oportunidade BETWEEN 0 AND 100),
    status                status_auditoria_t NOT NULL,
    resultado             jsonb          NOT NULL,                      -- resposta completa (SHAP, texto, intervalo…)
    criado_em             timestamptz    NOT NULL DEFAULT now()
);
CREATE INDEX analises_imovel_idx ON analises_auditoria (imovel_id, criado_em DESC);
CREATE INDEX analises_status_idx ON analises_auditoria (status, anomalia_pct);

-- Última auditoria de cada imóvel (usada nas listagens; imóveis ainda sem auditoria aparecem com colunas nulas)
CREATE VIEW imoveis_auditados AS
SELECT i.*, b.slug AS bairro_slug, b.nome AS bairro_nome,
       a.id AS analise_id, a.modelo_versao, a.preco_justo, a.preco_m2_real, a.preco_m2_estimado,
       a.anomalia_pct, a.residuo_normalizado, a.score_oportunidade, a.status,
       a.resultado, a.criado_em AS analisado_em
FROM imoveis i
JOIN bairros b ON b.id = i.bairro_id
LEFT JOIN LATERAL (
    SELECT * FROM analises_auditoria x WHERE x.imovel_id = i.id ORDER BY x.criado_em DESC, x.id DESC LIMIT 1
) a ON true;

-- ------------------------------------------------------------------------------------------------
-- Usuários, consultas salvas e alertas
-- ------------------------------------------------------------------------------------------------
CREATE TABLE usuarios (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email       citext  NOT NULL UNIQUE,
    nome        text    NOT NULL,
    senha_hash  text    NOT NULL,                                       -- scrypt (salt$hash)
    papel       papel_t NOT NULL DEFAULT 'b2c',
    criado_em   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE consultas_salvas (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    usuario_id  uuid NOT NULL REFERENCES usuarios (id) ON DELETE CASCADE,
    nome        text NOT NULL,
    filtros     jsonb NOT NULL,
    criado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consultas_usuario_idx ON consultas_salvas (usuario_id, criado_em DESC);

CREATE TABLE alertas (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    usuario_id         uuid NOT NULL REFERENCES usuarios (id) ON DELETE CASCADE,
    consulta_id        uuid NOT NULL REFERENCES consultas_salvas (id) ON DELETE CASCADE,
    desconto_min_pct   numeric(5, 2) NOT NULL DEFAULT 15 CHECK (desconto_min_pct BETWEEN 5 AND 80),
    ativo              boolean NOT NULL DEFAULT true,
    ultima_verificacao timestamptz NOT NULL DEFAULT now(),
    criado_em          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX alertas_ativos_idx ON alertas (ativo) WHERE ativo;

CREATE TABLE alertas_eventos (
    id            bigserial PRIMARY KEY,
    alerta_id     uuid NOT NULL REFERENCES alertas (id) ON DELETE CASCADE,
    imovel_id     text NOT NULL REFERENCES imoveis (id) ON DELETE CASCADE,
    anomalia_pct  numeric(7, 2) NOT NULL,
    visto         boolean NOT NULL DEFAULT false,
    criado_em     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (alerta_id, imovel_id)
);

-- ------------------------------------------------------------------------------------------------
-- Funções geoespaciais
-- ------------------------------------------------------------------------------------------------

-- Estatística do R$/m² anunciado na micro-região (raio em metros) em torno de um ponto.
CREATE OR REPLACE FUNCTION fn_estatisticas_microrregiao(
    p_lat double precision, p_lon double precision, p_finalidade finalidade_t,
    p_raio_m integer DEFAULT 500, p_excluir text DEFAULT NULL
) RETURNS TABLE (n bigint, preco_m2_medio numeric, preco_m2_mediano numeric) AS $$
    SELECT count(*),
           round(avg(preco_anunciado / area_util)::numeric, 2),
           round((percentile_cont(0.5) WITHIN GROUP (ORDER BY preco_anunciado / area_util))::numeric, 2)
    FROM imoveis
    WHERE finalidade = p_finalidade
      AND ST_DWithin(geom, ST_SetSRID(ST_MakePoint(p_lon, p_lat), 4326)::geography, p_raio_m)
      AND (p_excluir IS NULL OR id <> p_excluir);
$$ LANGUAGE sql STABLE;

-- Clusterização de micro-regiões por densidade (DBSCAN) — distâncias em metros via SIRGAS 2000 / UTM 23S.
CREATE OR REPLACE FUNCTION fn_microrregioes(
    p_finalidade finalidade_t, p_eps_m double precision DEFAULT 400, p_minpts integer DEFAULT 5
) RETURNS TABLE (cluster_id integer, n_imoveis bigint, preco_m2_medio numeric,
                 centro_lat double precision, centro_lon double precision, bairro_dominante text) AS $$
    WITH pts AS (
        SELECT i.geom::geometry AS g, i.preco_anunciado / i.area_util AS m2, b.nome AS bairro,
               ST_ClusterDBSCAN(ST_Transform(i.geom::geometry, 31983), eps := p_eps_m, minpoints := p_minpts) OVER () AS cid
        FROM imoveis i JOIN bairros b ON b.id = i.bairro_id
        WHERE i.finalidade = p_finalidade
    )
    SELECT cid, count(*), round(avg(m2)::numeric, 2),
           ST_Y(ST_Centroid(ST_Collect(g))), ST_X(ST_Centroid(ST_Collect(g))),
           mode() WITHIN GROUP (ORDER BY bairro)
    FROM pts WHERE cid IS NOT NULL
    GROUP BY cid ORDER BY cid;
$$ LANGUAGE sql STABLE;
