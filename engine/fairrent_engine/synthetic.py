"""Gerador de dados hedônicos SINTÉTICOS para demonstração e testes.

O mercado sintético segue uma função hedônica conhecida (log do R$/m² = efeito do bairro + área +
vagas + suítes + andar/elevador + idade + condomínio relativo + proximidade de metrô/avenida +
ruído espacial + ruído de mercado). Isso permite validar de ponta a ponta se o XGBoost + SHAP
recuperam os efeitos corretos. Em produção, treine com dados reais (ver train.py --csv).
"""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pandas as pd

from . import geo
from .reference import AVENIDAS, BAIRROS, CENTRO_REF, METRO_STATIONS

COEF = {
    "venda": dict(area=-0.11, vaga=0.040, suite=0.022, banho=0.012, andar_elev=0.005, andar_sem=-0.030,
                  sem_elev=-0.035, idade=-0.0035, novo=0.025, condo=-0.16, metro=0.07, metro_s=0.70,
                  av=0.030, av_s=0.25, casa=-0.05),
    "aluguel": dict(area=-0.16, vaga=0.030, suite=0.018, banho=0.010, andar_elev=0.004, andar_sem=-0.025,
                    sem_elev=-0.030, idade=-0.0030, novo=0.020, condo=-0.22, metro=0.09, metro_s=0.70,
                    av=0.035, av_s=0.25, casa=-0.04),
}
MARKET_NOISE = 0.07  # desvio-padrão (log) do ruído "natural" de mercado

_STREETS = ["Rua das Palmeiras", "Rua dos Jacarandás", "Rua Eucalipto", "Alameda das Orquídeas",
            "Rua Ipê Amarelo", "Rua das Acácias", "Av. dos Flamboyants", "Rua Girassol",
            "Rua das Magnólias", "Rua Quaresmeira", "Alameda dos Cedros", "Rua Pau-Brasil"]


def _sample_properties(n: int, rng: np.random.Generator) -> pd.DataFrame:
    w = np.array([b.peso for b in BAIRROS])
    bi = rng.choice(len(BAIRROS), size=n, p=w / w.sum())
    b = [BAIRROS[i] for i in bi]
    raio = np.array([x.raio_km for x in b])
    lat = np.array([x.lat for x in b]) + rng.normal(0, 1, n) * raio / 110.574 * 0.65
    lon = np.array([x.lon for x in b]) + rng.normal(0, 1, n) * raio / 102.0 * 0.65

    casa = rng.random(n) < np.array([x.perc_casas for x in b])
    area = np.where(
        casa,
        np.clip(np.exp(rng.normal(np.log(150), 0.42, n)), 60, 700),
        np.clip(np.exp(rng.normal(np.log(68), 0.38, n)), 26, 360),
    ).round()

    q_apt = np.clip(np.round(area / 27 + rng.normal(0, 0.6, n)), 1, 5)
    studio = (~casa) & (area < 36) & (rng.random(n) < 0.4)
    q_apt = np.where(studio, 0, q_apt)
    q_casa = np.clip(np.round(area / 42 + rng.normal(0, 0.7, n)), 2, 6)
    quartos = np.where(casa, q_casa, q_apt)
    suites = np.minimum(rng.binomial(np.maximum(quartos, 0).astype(int), np.where(casa, 0.40, 0.35)), quartos)
    banheiros = np.clip(np.maximum(1, suites + (quartos >= 2) + rng.integers(0, 2, n)), 1, 8)
    vagas = np.where(
        casa,
        np.clip(np.round(area / 55 + rng.normal(0, 0.9, n)), 0, 8),
        np.clip(np.round(area / 58 + rng.normal(0, 0.65, n)), 0, 5),
    )
    idade = np.clip(np.round(rng.gamma(2.2, 9.0, n)), 0, 70)
    andar = np.where(casa, 0, np.clip(np.floor(rng.exponential(7.0, n)) + 1, 1, 30))
    p_elev = np.where(idade <= 25, 0.85, 0.35)
    elevador = np.where(casa, 0, np.where(andar >= 5, 1, (rng.random(n) < p_elev).astype(int)))

    base_condo = np.array([x.condo_m2 for x in b])
    condo_m2 = base_condo * np.exp(rng.normal(0, 0.22, n)) * np.where(elevador == 1, 1.0, 0.7)
    gated = casa & (rng.random(n) < 0.18)
    condo_m2 = np.where(casa, np.where(gated, 0.5 * base_condo * np.exp(rng.normal(0, 0.25, n)), 0.0), condo_m2)
    taxa = np.round(condo_m2 * area / 10) * 10

    return pd.DataFrame(
        {
            "bairro_slug": [x.slug for x in b],
            "bairro": [x.nome for x in b],
            "tipo_imovel": np.where(casa, "casa", "apartamento"),
            "latitude": lat.round(6),
            "longitude": lon.round(6),
            "area_util": area,
            "quartos": quartos.astype(int),
            "suites": suites.astype(int),
            "banheiros": banheiros.astype(int),
            "vagas_garagem": vagas.astype(int),
            "andar": andar.astype(int),
            "tem_elevador": elevador.astype(bool),
            "idade_predio": idade.astype(int),
            "taxa_condominio": taxa,
            "_base_venda": [x.venda_m2 for x in b],
            "_base_aluguel": [x.aluguel_m2 for x in b],
            "_base_condo": base_condo,
        }
    )


def hedonic_log_m2(df: pd.DataFrame, finalidade: str) -> np.ndarray:
    """Log do R$/m² 'verdadeiro' do mercado sintético (sem ruído)."""
    c = COEF[finalidade]
    base = np.log(df["_base_venda" if finalidade == "venda" else "_base_aluguel"].to_numpy())
    casa = (df["tipo_imovel"] == "casa").to_numpy()
    area = df["area_util"].to_numpy()
    andar = df["andar"].to_numpy()
    elev = df["tem_elevador"].to_numpy().astype(bool)
    idade = df["idade_predio"].to_numpy()

    eff = c["area"] * np.log(area / np.where(casa, 150.0, 70.0))
    eff += c["vaga"] * (df["vagas_garagem"].to_numpy() - 1)
    eff += c["suite"] * df["suites"].to_numpy()
    eff += c["banho"] * (df["banheiros"].to_numpy() - 2)
    apt = ~casa
    eff += np.where(apt & elev, c["andar_elev"] * (np.minimum(andar, 25) - 8), 0.0)
    eff += np.where(apt & ~elev, c["sem_elev"] + c["andar_sem"] * (andar - 1), 0.0)
    eff += c["idade"] * (idade - 15) + np.where(idade <= 2, c["novo"], 0.0)
    condo_m2 = df["taxa_condominio"].to_numpy() / area
    rel = np.where(condo_m2 > 0, condo_m2 / df["_base_condo"].to_numpy(), 1.0)
    eff += np.where(condo_m2 > 0, c["condo"] * np.log(np.clip(rel, 0.2, 5.0)), 0.0)

    lat, lon = df["latitude"].to_numpy(), df["longitude"].to_numpy()
    d_metro, _ = geo.nearest_point(lat, lon, METRO_STATIONS)
    d_av, _ = geo.nearest_polyline(lat, lon, AVENIDAS)
    eff += c["metro"] * np.exp(-d_metro / c["metro_s"]) - 0.04
    eff += c["av"] * np.exp(-d_av / c["av_s"]) - 0.01
    eff += np.where(casa, c["casa"], 0.0)
    eff += 0.045 * np.sin(lat * 350.0) * np.cos(lon * 350.0)  # textura espacial intra-bairro
    return base + eff


def _round_price(p: np.ndarray, finalidade: str) -> np.ndarray:
    return np.round(p / 1000) * 1000 if finalidade == "venda" else np.round(p / 10) * 10


def generate_market(n: int, finalidade: str, seed: int = 42, noise: float = MARKET_NOISE) -> pd.DataFrame:
    """Dataset de TREINO: mercado 'normal', sem anomalias injetadas."""
    rng = np.random.default_rng(seed)
    df = _sample_properties(n, rng)
    log_m2 = hedonic_log_m2(df, finalidade) + rng.normal(0, noise, n)
    df["finalidade"] = finalidade
    df["preco_anunciado"] = _round_price(np.exp(log_m2) * df["area_util"].to_numpy(), finalidade)
    return df.drop(columns=[c for c in df.columns if c.startswith("_")])


def generate_listings(n: int, finalidade: str, seed: int = 7, id_start: int = 1000,
                      today: date | None = None) -> pd.DataFrame:
    """Anúncios a auditar: mercado normal + ~12% subprecificados + ~12% superprecificados."""
    today = today or date.today()
    rng = np.random.default_rng(seed)
    df = _sample_properties(n, rng)
    noise = rng.normal(0, MARKET_NOISE, n)
    u = rng.random(n)
    anom = np.zeros(n)
    neg = u < 0.12
    pos = (u >= 0.12) & (u < 0.24)
    anom[neg] = -rng.uniform(0.12, 0.35, neg.sum())
    anom[pos] = rng.uniform(0.12, 0.40, pos.sum())
    log_m2 = hedonic_log_m2(df, finalidade) + noise + anom

    df["finalidade"] = finalidade
    df["preco_anunciado"] = _round_price(np.exp(log_m2) * df["area_util"].to_numpy(), finalidade)
    ids = [f"IMV-{id_start + i}" for i in range(n)]
    df.insert(0, "id", ids)
    nums = rng.integers(10, 2400, n)
    ruas = rng.choice(_STREETS, n)
    df["endereco"] = [f"{r}, {k}" for r, k in zip(ruas, nums)]
    df["titulo"] = [
        f"{'Casa' if t == 'casa' else 'Apartamento'} {q if q else 'studio'}{' quartos' if q > 1 else (' quarto' if q == 1 else '')} em {b}"
        .replace("studio quartos", "studio")
        for t, q, b in zip(df["tipo_imovel"], df["quartos"], df["bairro"])
    ]
    df["url_anuncio"] = [f"https://anuncios.example.com/{finalidade}/{i.lower()}" for i in ids]
    df["anunciado_em"] = [(today - timedelta(days=int(k))).isoformat() for k in rng.integers(0, 60, n)]
    df = df.drop(columns=[c for c in df.columns if c.startswith("_")])
    # coluna de verificação usada só em testes/seed (verdade-terreno da anomalia injetada)
    df["_anomalia_injetada_pct"] = np.round((np.exp(anom) - 1) * 100, 2)
    return df
