"""Gera os arquivos de seed (bairros, métricas históricas, anúncios) em db/seed/*.json.

    python -m fairrent_engine.seed --out ../db/seed

Os mesmos JSONs alimentam (a) o script de seed do PostgreSQL e (b) o modo em memória do backend Node.
Todos os dados são SINTÉTICOS (endereços fictícios, links em example.com).
"""
from __future__ import annotations

import argparse
import json
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from .reference import BAIRROS
from .synthetic import generate_listings

N_VENDA, N_ALUGUEL = 720, 480
MESES = 12


def _first_of_month(today: date, back: int) -> date:
    y, m = today.year, today.month - back
    while m <= 0:
        m += 12
        y -= 1
    return date(y, m, 1)


def build(today: date | None = None, seed: int = 7):
    today = today or date.today()
    venda = generate_listings(N_VENDA, "venda", seed=seed, id_start=1000, today=today)
    alug = generate_listings(N_ALUGUEL, "aluguel", seed=seed + 1, id_start=1000 + N_VENDA, today=today)
    df = pd.concat([venda, alug], ignore_index=True)

    imoveis = []
    for r in df.drop(columns=["_anomalia_injetada_pct", "bairro"]).to_dict("records"):
        r["tem_elevador"] = bool(r["tem_elevador"])
        for k in ("quartos", "suites", "banheiros", "vagas_garagem", "andar", "idade_predio"):
            r[k] = int(r[k])
        for k in ("area_util", "taxa_condominio", "preco_anunciado", "latitude", "longitude"):
            r[k] = float(r[k])
        imoveis.append(r)

    bairros = [
        {"slug": b.slug, "nome": b.nome, "cidade": "São Paulo", "uf": "SP",
         "latitude": b.lat, "longitude": b.lon, "raio_m": int(b.raio_km * 1000 * 1.6)}
        for b in BAIRROS
    ]

    rng = np.random.default_rng(seed + 99)
    metricas = []
    df["preco_m2"] = df["preco_anunciado"] / df["area_util"]
    df["condo_m2"] = df["taxa_condominio"] / df["area_util"]
    for b in BAIRROS:
        for fin in ("venda", "aluguel"):
            g = df[(df.bairro_slug == b.slug) & (df.finalidade == fin)]
            atual = float(g.preco_m2.mean()) if len(g) >= 5 else (b.venda_m2 if fin == "venda" else b.aluguel_m2)
            condo = float(g.loc[g.condo_m2 > 0, "condo_m2"].mean()) if (g.condo_m2 > 0).any() else b.condo_m2
            cresc = rng.uniform(0.002, 0.012)  # valorização mensal média do bairro
            for k in range(MESES):
                ruido = rng.normal(0, 0.004)
                metricas.append({
                    "bairro_slug": b.slug,
                    "finalidade": fin,
                    "referencia": _first_of_month(today, k).isoformat(),
                    "preco_m2_medio": round(atual / (1 + cresc) ** k * (1 + (ruido if k else 0)), 2),
                    "condominio_m2_medio": round(condo / (1 + cresc / 2) ** k, 2),
                    "n_anuncios": int(len(g)) if k == 0 else int(max(5, len(g) * rng.uniform(0.7, 1.2))),
                })
    return bairros, metricas, imoveis


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[2] / "db" / "seed")
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args(argv)
    bairros, metricas, imoveis = build(seed=args.seed)
    args.out.mkdir(parents=True, exist_ok=True)
    for name, data in (("bairros", bairros), ("bairros_metricas", metricas), ("imoveis", imoveis)):
        (args.out / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"[seed] {name}.json: {len(data)} registros")


if __name__ == "__main__":
    main()
