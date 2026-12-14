# FairRent Audit

Detector de anomalias de precificação imobiliária **com explicabilidade algorítmica (XAI)**.
Para cada anúncio (venda ou aluguel) o sistema estima o valor justo de mercado por m², compara com o preço pedido e classifica:

| Status | Regra | Na interface |
|---|---|---|
| `SUBAVALIADO` | preço pedido ≥ 10 % **abaixo** do valor justo | Oportunidade (−18 % abaixo do mercado) |
| `PRECO_JUSTO` | variação dentro de ±10 % | Preço justo |
| `SUPERAVALIADO` | preço pedido ≥ 10 % **acima** do valor justo | Superavaliado (+25 % acima) |

O diferencial é o **Explica-Preço**: valores SHAP mostram, em R$ e em %, quais características puxaram o m² para cima ou para baixo, e um texto em português resume o resultado.

> **Os dados desta instalação são sintéticos.** Os 1.200 anúncios de demonstração (720 de venda, 480 de aluguel, 14 bairros de São Paulo) e os modelos treinados no build são gerados por `engine/fairrent_engine/synthetic.py` e **não representam o mercado real**. A interface avisa isso. Para uso real, treine com dados reais (veja [Dados reais](#dados-reais-e-retreino)).

## Arquitetura

```
 Navegador ── HTTPS ──►  API Node/Express  (api/)          serve também o frontend compilado (web/dist)
 (web/: HTML + Tailwind        │   ├── PostgreSQL 16 + PostGIS  (db/)   imóveis, bairros, auditorias, contas, alertas
  + Chart.js + Leaflet)        │   └── HTTP/JSON + X-Engine-Key ──►  Motor de IA (engine/)
                               │                                     FastAPI · pandas · XGBoost · SHAP
                               └── worker de alertas (setInterval)
```

- **Só a API fala com o motor**; o navegador nunca. O motor não é publicado fora da rede do compose.
- Sem `DATABASE_URL`, a API roda em **modo memória** com os mesmos dados (`db/seed/*.json`) — útil para desenvolver sem Postgres.

## Estrutura

```
api/      Node/Express: rotas REST, auth, buscas salvas, alertas, store Postgres e memória, testes (node:test)
engine/   Python: dados sintéticos, treino XGBoost, auditoria, SHAP, texto em PT-BR, testes (pytest)
web/      Frontend: Tailwind v4 + esbuild; Chart.js (waterfall SHAP), Leaflet + leaflet.heat (mapa de calor)
db/       init/001_schema.sql (PostGIS, DBSCAN) e seed/*.json
docs/     example-audit-response.json (resposta real do endpoint)
_legacy/  versões anteriores, mantidas só como referência (veja _legacy/README.md)
```

## Início rápido

### Docker (stack completa)

```bash
cp .env.example .env          # preencha POSTGRES_PASSWORD, JWT_SECRET e ENGINE_API_KEY (openssl rand -hex 32)
docker compose up --build
# http://localhost:3000
```

No primeiro boot a API grava os dados de demonstração e audita todos os anúncios (alguns segundos); `GET /api/v1/health` mostra o progresso (`audited` / `total`).

### Sem Docker

```bash
# 1) motor de IA
cd engine && pip install -r requirements.txt
python -m fairrent_engine.train                       # ~3 s, dados sintéticos
uvicorn fairrent_engine.app:app --port 8000

# 2) frontend (gera web/dist)
cd web && npm install && npm run build

# 3) API — sem DATABASE_URL usa o modo memória; http://localhost:3000
cd api && npm install && npm start
```

Com PostgreSQL/PostGIS local: `createdb fairrent && psql fairrent -f db/init/001_schema.sql` e inicie a API com
`DATABASE_URL=postgres://usuario:senha@localhost:5432/fairrent` (o seed e a primeira auditoria rodam sozinhos).

### Variáveis principais

| Variável | Onde | Padrão | Para quê |
|---|---|---|---|
| `DATABASE_URL` | api | vazio (memória) | conexão PostgreSQL |
| `ENGINE_URL` / `ENGINE_API_KEY` | api, engine | `http://localhost:8000` / vazio | endereço do motor e chave `X-Engine-Key` entre serviços |
| `JWT_SECRET` | api | — | **obrigatório em produção** (a API recusa subir sem) |
| `COOKIE_SECURE`, `TRUST_PROXY` | api | `true` em produção / desligado | atrás de HTTPS use `COOKIE_SECURE=true` e `TRUST_PROXY=1` |
| `ADMIN_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | api | vazio | operação (`/api/v1/admin/*`); senha ≥ 12 caracteres |
| `ALERT_INTERVAL_MIN` | api | `10` | frequência do worker de alertas (0 desliga) |
| `ANOMALY_THRESHOLD_PCT` | engine | `10` | limiar da spec (±10 %) |
| `TILE_URL` | api | tiles públicos do OSM | provedor do mapa (o OSM público é só para demonstração) |

Lista completa em `api/src/config.js` e `engine/fairrent_engine/config.py`.

## API REST (`/api/v1`)

| Método e rota | Função |
|---|---|
| `POST /audit-property` | audita um imóvel cadastrado (`{"property_id":"IMV-1021"}`; `refresh:true` reaudita) **ou** um anúncio avulso (corpo abaixo, não grava nada) |
| `POST /audit-batch` | até 200 anúncios avulsos por chamada (contas `b2b`/`admin`) |
| `GET /properties` | busca com filtros e paginação; devolve também a contagem por status |
| `GET /properties/:id`, `GET /properties/by-url?url=` | detalhe; busca por link **já cadastrado** (não há scraping de portais) |
| `GET /heatmap` | pontos e células de R$/m² para o mapa de calor |
| `GET /neighborhoods`, `/neighborhoods/:slug/history` | bairros, média de R$/m² e série histórica |
| `GET /micro-regions` | micro-regiões por densidade (DBSCAN no PostGIS) |
| `POST /auth/register`, `/login`, `/logout`, `GET /auth/me` | contas; o cadastro público cria sempre `b2c`. Para promover: `UPDATE usuarios SET papel = 'b2b' WHERE email = '...'` (ou `ADMIN_EMAIL`/`ADMIN_PASSWORD` para o admin) |
| `GET/POST/PATCH/DELETE /saved-queries` | buscas salvas, com alerta opcional de oportunidade |
| `GET /alerts`, `POST /alerts/read-all`, `/alerts/:id/read` | alertas disparados |
| `POST /admin/reaudit`, `/audit-pending`, `/run-alerts`, `/seed` | operação (papel admin ou `X-Admin-Key`) |

Filtros de `/properties` e `/heatmap`: `finalidade`, `bairro`, `raio_km` (a partir do centro do bairro; `lat`/`lon` alternativos), `tipo`, `area_min`, `area_max`, `quartos_min`, `vagas_min`, `preco_min`, `preco_max`, `score_min`, `status`, `sort`, `page`, `limit` (≤ 100). Parâmetros desconhecidos são ignorados.

Auditoria avulsa:

```bash
curl -X POST localhost:3000/api/v1/audit-property -H 'content-type: application/json' -d '{
  "finalidade":"venda","tipo":"apartamento","bairro":"Pinheiros","asking_price":877000,
  "area_util":71,"quartos":2,"suites":1,"vagas_garagem":1,"andar":8,"tem_elevador":true,
  "taxa_condominio":1290,"idade_predio":12 }'
```

Resposta (recortada; o arquivo completo está em `docs/example-audit-response.json`). As chaves da spec vêm primeiro; as demais são extras:

```json
{
  "property_id": "IMV-1021",
  "asking_price": 877000,
  "estimated_fair_price": 1030049.49,
  "price_per_m2_actual": 12352.11,
  "price_per_m2_estimated": 14507.74,
  "status": "SUBAVALIADO",
  "anomaly_percentage": -14.86,
  "score_opportunity": 98,
  "shap_explanations": [
    { "feature": "localizacao", "impact_value": 211496.31, "description": "Localização em Pinheiros (5,7 km do centro)",
      "impact_pct": 26.17, "impact_per_m2": 2978.82, "direction": "aumenta", "label": "Localização", "shap_value": 0.23249 },
    { "feature": "taxa_condominio", "impact_value": -41799.2, "impact_pct": -4.49, "...": "..." }
  ],
  "location_context": { "neighborhood": "Pinheiros", "neighborhood_avg_m2": 14893.38, "nearest_metro": "Faria Lima", "dist_metro_km": 0.504, "...": "..." },
  "residual_normalized": -1.96,
  "severity": "moderada",
  "fair_price_interval": { "confidence": 0.8, "low": 927214.74, "high": 1144289.34 },
  "baseline": { "price_per_m2": 11255.21, "price_total": 799119.9, "note": "..." },
  "explanation_text": "Este imóvel está 14,9% abaixo do mercado: o anúncio pede R$ 12.352/m² contra R$ 14.508/m² estimados ... Embora a localização (Pinheiros) valorize o imóvel (+26,2%), o condomínio (R$ 1.290/mês, 34% acima da mediana do bairro) pesa contra o valor justo (−4,5%). ...",
  "caveats": ["Descontos grandes podem refletir fatores que o modelo não enxerga ..."]
}
```

## Como o motor decide

1. **Modelo.** XGBoost sobre `ln(R$/m²)` (um modelo para venda, outro para aluguel). Features: `area_util, quartos, suites, banheiros, vagas_garagem, andar, tem_elevador, idade_predio, condominio_rel, tipo_casa, latitude, longitude, dist_centro_km, dist_metro_km, dist_avenida_km`. Campos opcionais ausentes (banheiros, andar, distâncias etc.) recebem valores padrão ou da referência do bairro.
2. **Valor justo** = `exp(previsão) × área`. **Anomalia %** = `(preço pedido − valor justo) / valor justo × 100`; o status vem do limiar de ±10 %.
3. **Resíduo normalizado** `z = (ln R$/m² pedido − ln R$/m² estimado) / σ`, com σ calibrado nos resíduos de validação (MAD robusto). **Score de oportunidade** = `100 · Φ(−z)`: 50 é neutro, perto de 100 é muito abaixo do esperado.
4. **SHAP.** O modelo prevê `base + Σ φᵢ` em escala log. Fatores correlatos são agrupados (ex.: andar + elevador; latitude + longitude + distância ao centro). `impact_pct = (e^φ − 1)·100` é o efeito multiplicativo no R$/m²; `impact_value` converte para R$ no preço total pela média logarítmica (LMDI), de modo que **`baseline.price_total + Σ impact_value = estimated_fair_price`** exatamente (verificado nos testes e em dados reais).
5. **Intervalo** de 80 % para o valor justo (`fair_price_interval`) e avisos quando atributos caem fora da faixa vista no treino.

## Dados reais e retreino

```bash
cd engine && python -m fairrent_engine.train --csv meus_dados.csv     # colunas esperadas: veja o docstring de train.py
cd api && npm run audit:all -- --all                                  # reaudita todos os imóveis com o modelo novo
```

Em produção, monte os modelos em `/app/models` do container do motor (há um exemplo comentado no `docker-compose.yml`) e use `POST /api/v1/admin/reaudit` para reauditar em segundo plano. Ao carregar, o motor **recusa modelos treinados com outro conjunto de features** (`/health` fica `degraded`, `/v1/*` responde 503) em vez de falhar a cada requisição.

## Segurança (resumo)

Senhas com scrypt; sessão em cookie `HttpOnly`/`SameSite=Lax` (ou `Authorization: Bearer` para clientes de API); proteção contra POST de outra origem; CSP restritiva (`default-src 'self'`) com fontes e bibliotecas servidas localmente; limites de requisição por rota (auditar é mais restrito); validação com zod; chave de serviço entre API e motor. Em produção use **HTTPS** (a CSP ativa `upgrade-insecure-requests` e HSTS em `NODE_ENV=production`; em `http://localhost` funciona normalmente).

## Testes

```bash
cd engine && pip install -r requirements-dev.txt && pytest -q     # 25 testes
cd api && npm test                                               # 24 testes (store em memória + motor simulado)
```

## Limitações e próximos passos

- **Dados sintéticos.** Nada aqui mede o mercado real até que o modelo seja treinado com dados reais, com licença de uso clara.
- **Linha de base do SHAP.** O ponto de partida do gráfico é o "imóvel médio" do mercado modelado (a cidade toda), então a *localização* costuma ser o maior fator (ex.: +26 % em Pinheiros). Uma base por bairro e tipo (média das contribuições SHAP do próprio bairro) tornaria o texto mais informativo sobre o que diferencia *este* anúncio de seus vizinhos.
- **Anúncio por link.** A busca por link só encontra anúncios já cadastrados; extrair dados de portais exige acordo de uso/API do portal, por isso não há scraping.
- **Teste de integração do Docker.** `docker-compose.yml` e os Dockerfiles foram validados por etapas (compose válido; `npm ci`/build do frontend, API e treino/serviço do motor a partir de cópias limpas), mas a imagem em si não foi construída neste ambiente.
