"""CLI de treino.

    python -m fairrent_engine.train                      # dados sintéticos (demo)
    python -m fairrent_engine.train --csv meus_dados.csv # dados reais
    python -m fairrent_engine.train --if-missing         # só treina se não houver modelo salvo

Colunas esperadas no CSV (uma linha por anúncio/transação):
    finalidade (venda|aluguel), tipo_imovel (apartamento|casa), bairro, latitude, longitude,
    area_util, quartos, suites, banheiros, vagas_garagem, andar, tem_elevador, idade_predio,
    taxa_condominio (R$/mês), preco_anunciado (R$ ou R$/mês)
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import pandas as pd

from .config import FINALIDADES, MODEL_DIR
from .model import train_model
from .synthetic import generate_market


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Treina os modelos XGBoost do FairRent Audit")
    ap.add_argument("--csv", type=Path, help="CSV com dados reais de mercado")
    ap.add_argument("--n", type=int, default=14000, help="linhas sintéticas por finalidade")
    ap.add_argument("--out", type=Path, default=MODEL_DIR)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--if-missing", action="store_true", help="não retreina se os modelos já existem")
    args = ap.parse_args(argv)

    if args.if_missing and all((args.out / f"{f}.json").exists() for f in FINALIDADES):
        print(f"[train] modelos já existem em {args.out} — nada a fazer")
        return 0

    real = pd.read_csv(args.csv) if args.csv else None
    for f in FINALIDADES:
        if real is not None:
            df, source = real[real["finalidade"] == f], f"csv:{args.csv.name}"
        else:
            df, source = generate_market(args.n, f, seed=args.seed + (0 if f == "venda" else 1)), "synthetic"
        model = train_model(df, f, source=source, seed=args.seed)
        model.save(args.out)
        m = model.meta["metrics"]
        print(f"[train] {f:8s} n={model.meta['n_train']:>6} σ={model.sigma:.3f} "
              f"R²(log)={m['r2_log']:.3f} MAPE={m['mape_pct']:.1f}% ±10%={m['share_within_10pct']:.0%} "
              f"({model.meta['train_seconds']}s) → {args.out}/{f}.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())
