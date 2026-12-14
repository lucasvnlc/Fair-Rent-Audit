"""Higienização (Pandas/NumPy) e engenharia de atributos hedônicos."""
from __future__ import annotations

import re
import unicodedata

import numpy as np
import pandas as pd

from . import geo
from .reference import AVENIDAS, BAIRRO_BY_SLUG, BAIRROS, CENTRO_REF, METRO_STATIONS, nearest_bairro

# Colunas que alimentam o XGBoost (ordem importa — é salva no meta do modelo).
FEATURES: list[str] = [
    "area_util",
    "quartos",
    "suites",
    "banheiros",
    "vagas_garagem",
    "andar",
    "tem_elevador",
    "idade_predio",
    "condominio_rel",   # condomínio R$/m² ÷ mediana do bairro (0 = sem condomínio)
    "tipo_casa",        # 0 = apartamento, 1 = casa
    "latitude",
    "longitude",
    "dist_centro_km",
    "dist_metro_km",
    "dist_avenida_km",
]

RAW_REQUIRED = ["latitude", "longitude", "area_util"]


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", str(text)).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def _resolve_bairro(row_bairro, lat, lon):
    if row_bairro is not None and not (isinstance(row_bairro, float) and np.isnan(row_bairro)):
        slug = slugify(row_bairro)
        if slug in BAIRRO_BY_SLUG:
            return BAIRRO_BY_SLUG[slug]
    return nearest_bairro(float(lat), float(lon))


def compute_reference(df: pd.DataFrame) -> dict:
    """Estatísticas de referência por bairro (medianas), calculadas sobre o dataset de treino.

    São usadas (a) como denominador de `condominio_rel` e (b) nas descrições em linguagem natural
    ("área 12 m² acima da mediana do bairro").
    """
    d = df.copy()
    d["bairro_slug"] = [
        _resolve_bairro(b, la, lo).slug for b, la, lo in zip(d.get("bairro", [None] * len(d)), d.latitude, d.longitude)
    ]
    d["condo_m2"] = d["taxa_condominio"].fillna(0) / d["area_util"]
    d["preco_m2"] = d["preco_anunciado"] / d["area_util"]
    by = {}
    for slug, g in d.groupby("bairro_slug"):
        com_condo = g.loc[(g.condo_m2 > 0) & (g.tipo_imovel == "apartamento"), "condo_m2"]
        by[slug] = {
            "nome": BAIRRO_BY_SLUG[slug].nome,
            "n": int(len(g)),
            "area_mediana": float(g.area_util.median()),
            "vagas_media": float(g.vagas_garagem.fillna(0).mean()),
            "idade_mediana": float(g.idade_predio.median()) if g.idade_predio.notna().any() else 15.0,
            "condo_m2_mediana": float(com_condo.median()) if len(com_condo) else 10.0,
            "preco_m2_mediano": float(g.preco_m2.median()),
        }
    glob_condo = d.loc[(d.condo_m2 > 0) & (d.tipo_imovel == "apartamento"), "condo_m2"]
    return {
        "by_bairro": by,
        "global": {
            "condo_m2_mediana": float(glob_condo.median()) if len(glob_condo) else 10.0,
            "area_mediana": float(d.area_util.median()),
        },
    }


def prepare_frame(df: pd.DataFrame, reference: dict) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Limpa o dataframe bruto e devolve (X, aux).

    X   — exatamente as colunas de FEATURES, prontas para o modelo.
    aux — metadados úteis às explicações (bairro resolvido, estação de metrô mais próxima, etc.).
    """
    missing = [c for c in RAW_REQUIRED if c not in df.columns]
    if missing:
        raise ValueError(f"Colunas obrigatórias ausentes: {missing}")

    d = df.copy().reset_index(drop=True)
    for col in ["latitude", "longitude", "area_util", "quartos", "suites", "banheiros", "vagas_garagem",
                "andar", "idade_predio", "taxa_condominio"]:
        d[col] = pd.to_numeric(d[col] if col in d.columns else np.nan, errors="coerce")
    if d[RAW_REQUIRED].isna().any().any():
        raise ValueError("latitude, longitude e area_util não podem ser nulos")

    tipo = d["tipo_imovel"] if "tipo_imovel" in d.columns else pd.Series(["apartamento"] * len(d))
    d["tipo_casa"] = (tipo.fillna("apartamento").astype(str).str.lower() == "casa").astype(int)
    casa = d["tipo_casa"] == 1

    d["area_util"] = d["area_util"].clip(10, 5000)
    d["quartos"] = d["quartos"].fillna(0).clip(0, 20).round()
    d["suites"] = d["suites"].fillna(0).clip(0, 20).round()
    d["suites"] = np.minimum(d["suites"], np.maximum(d["quartos"], 1))
    d["banheiros"] = d["banheiros"].fillna(np.maximum(1, np.maximum(d["suites"], np.round(d["quartos"] * 0.6)))).clip(0, 20)
    d["vagas_garagem"] = d["vagas_garagem"].fillna(0).clip(0, 20).round()
    d["idade_predio"] = d["idade_predio"].fillna(15.0).clip(0, 150)
    d["taxa_condominio"] = d["taxa_condominio"].fillna(0).clip(lower=0)

    d["andar"] = d["andar"].fillna(5).clip(0, 120).round()
    d.loc[casa, "andar"] = 0
    if "tem_elevador" in d.columns:
        elev = d["tem_elevador"].map(lambda v: np.nan if v is None or (isinstance(v, float) and np.isnan(v)) else float(bool(v)))
    else:
        elev = pd.Series(np.nan, index=d.index)
    d["tem_elevador"] = elev.fillna(((d["andar"] >= 5) | (d["idade_predio"] <= 25)).astype(float))
    d.loc[casa, "tem_elevador"] = 0.0

    # --- geografia -------------------------------------------------------------------------
    lat, lon = d["latitude"].to_numpy(), d["longitude"].to_numpy()
    d["dist_centro_km"] = geo.haversine_km(lat, lon, CENTRO_REF[0], CENTRO_REF[1])
    d["dist_metro_km"], m_idx = geo.nearest_point(lat, lon, METRO_STATIONS)
    d["dist_avenida_km"], av_names = geo.nearest_polyline(lat, lon, AVENIDAS)

    bairros = [
        _resolve_bairro(b, la, lo)
        for b, la, lo in zip(d["bairro"] if "bairro" in d.columns else [None] * len(d), lat, lon)
    ]
    by = reference["by_bairro"]
    glob_condo = reference["global"]["condo_m2_mediana"]
    ref_condo = np.array([by.get(b.slug, {}).get("condo_m2_mediana", glob_condo) for b in bairros])
    condo_m2 = d["taxa_condominio"].to_numpy() / d["area_util"].to_numpy()
    d["condominio_rel"] = np.where(condo_m2 > 0, condo_m2 / ref_condo, 0.0)

    aux = pd.DataFrame(
        {
            "bairro_slug": [b.slug for b in bairros],
            "bairro_nome": [b.nome for b in bairros],
            "metro_nome": [METRO_STATIONS[i][0] for i in m_idx],
            "avenida_nome": av_names,
            "condo_m2": condo_m2,
            "ref_condo_m2": ref_condo,
        }
    )
    return d[FEATURES].astype(float), aux
