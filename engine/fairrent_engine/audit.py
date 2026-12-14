"""Auditoria de anomalias: estimativa justa → resíduo normalizado → status → SHAP."""
from __future__ import annotations

import math
import threading

import numpy as np
import pandas as pd

from . import config
from .explain import build_text, explain_rows, fmt_num
from .features import prepare_frame
from .model import ModelRegistry, PricingModel
from .schemas import PropertyIn

_LOCK = threading.Lock()  # XGBoost/SHAP não são projetados para chamadas concorrentes no mesmo booster
Z80 = 1.2815515655446004  # quantil 90% da normal → intervalo central de 80%


def _phi(z: float) -> float:
    """CDF da normal padrão."""
    return 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))


def classify(anomaly_pct: float, threshold: float = config.ANOMALY_THRESHOLD_PCT) -> str:
    if anomaly_pct <= -threshold:
        return "SUBAVALIADO"
    if anomaly_pct >= threshold:
        return "SUPERAVALIADO"
    return "PRECO_JUSTO"


def severity(status: str, z: float) -> str:
    if status == "PRECO_JUSTO":
        return "nenhuma"
    a = abs(z)
    return "forte" if a >= config.STRONG_Z else ("moderada" if a >= 1.0 else "leve")


def _range_warnings(model: PricingModel, X: pd.DataFrame, i: int) -> list[str]:
    out = []
    for f, label, unit in (("area_util", "área útil", "m²"), ("idade_predio", "idade", "anos"),
                           ("vagas_garagem", "vagas", ""), ("dist_centro_km", "distância ao centro", "km")):
        lo, hi = model.meta["feature_ranges"][f]
        v = float(X.iloc[i][f])
        if v < lo - 1e-9 or v > hi + 1e-9:
            out.append(f"{label} ({fmt_num(v, 1)} {unit}".strip() + f") fora da faixa vista no treino "
                       f"({fmt_num(lo, 0)}–{fmt_num(hi, 0)} {unit}".strip() + "): estimativa menos confiável")
    return out


def _audit_group(model: PricingModel, items: list[PropertyIn]) -> list[dict]:
    raw = [it.model_dump() for it in items]
    df = pd.DataFrame(raw)
    X, aux = prepare_frame(df, model.reference)
    area = X["area_util"].to_numpy()
    pred_log = model.predict_log(X)
    fair_m2 = np.exp(pred_log)
    sigma = model.sigma

    asking = df["preco_anunciado"].to_numpy(dtype=float)
    asking_m2 = asking / area
    fair_total = fair_m2 * area
    anomaly = (asking - fair_total) / fair_total * 100.0
    z = (np.log(asking_m2) - pred_log) / sigma   # resíduo normalizado (escala log)

    groups, meta = explain_rows(model, X, aux, raw, pred_log, area)
    base_m2_arr = meta["base_price_per_m2"]

    results = []
    for i, it in enumerate(items):
        status = classify(float(anomaly[i]))
        slug = aux.iloc[i]["bairro_slug"]
        ref = model.reference["by_bairro"].get(slug, {})
        ctx = it.contexto_bairro.preco_m2_medio if it.contexto_bairro and it.contexto_bairro.preco_m2_medio else ref.get("preco_m2_mediano")
        text, caveats = build_text(status, float(anomaly[i]), float(asking_m2[i]), float(fair_m2[i]), groups[i], it.finalidade,
                                  float(base_m2_arr[i]))
        warnings = _range_warnings(model, X, i)
        if warnings:
            caveats = caveats + ["Atributos fora do padrão do treino reduzem a confiança da estimativa."]
        results.append({
            "property_id": it.property_id,
            "asking_price": round(float(asking[i]), 2),
            "estimated_fair_price": round(float(fair_total[i]), 2),
            "price_per_m2_actual": round(float(asking_m2[i]), 2),
            "price_per_m2_estimated": round(float(fair_m2[i]), 2),
            "status": status,
            "anomaly_percentage": round(float(anomaly[i]), 2),
            "score_opportunity": int(round(100 * _phi(-float(z[i])))),
            "shap_explanations": groups[i],
            "location_context": {
                "neighborhood": aux.iloc[i]["bairro_nome"],
                "neighborhood_avg_m2": round(float(ctx), 2) if ctx else None,
                "asking_vs_neighborhood_pct": round(float((asking_m2[i] / ctx - 1) * 100), 2) if ctx else None,
                "fair_vs_neighborhood_pct": round(float((fair_m2[i] / ctx - 1) * 100), 2) if ctx else None,
                "dist_metro_km": round(float(X.iloc[i]["dist_metro_km"]), 3),
                "nearest_metro": aux.iloc[i]["metro_nome"],
            },
            "finalidade": it.finalidade,
            "residual_normalized": round(float(z[i]), 3),
            "severity": severity(status, float(z[i])),
            "fair_price_interval": {
                "confidence": 0.8,
                "low": round(float(fair_total[i] * math.exp(-Z80 * sigma)), 2),
                "high": round(float(fair_total[i] * math.exp(Z80 * sigma)), 2),
            },
            "baseline": {
                "price_per_m2": round(float(base_m2_arr[i]), 2),
                "price_total": round(float(base_m2_arr[i] * area[i]), 2),
                "note": "Valor esperado para o imóvel 'médio' do mercado modelado, com a mesma área; "
                        "os fatores SHAP somam da base até o valor justo.",
            },
            "explanation_text": text,
            "caveats": caveats,
            "warnings": warnings,
            "model": {"version": model.version, "sigma": sigma, "shap_backend": meta["backend"]},
        })
    return results


def audit_batch(registry: ModelRegistry, items: list[PropertyIn]) -> list[dict]:
    """Audita uma lista de imóveis (pode misturar venda e aluguel), preservando a ordem."""
    out: list[dict | None] = [None] * len(items)
    by_fin: dict[str, list[int]] = {}
    for i, it in enumerate(items):
        by_fin.setdefault(it.finalidade, []).append(i)
    with _LOCK:
        for fin, idxs in by_fin.items():
            res = _audit_group(registry.get(fin), [items[i] for i in idxs])
            for i, r in zip(idxs, res):
                out[i] = r
    return out  # type: ignore[return-value]
