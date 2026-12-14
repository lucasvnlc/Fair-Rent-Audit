"""Treino, persistência e carga do modelo de precificação hedônica (XGBoost)."""
from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from xgboost import XGBRegressor

from . import __version__
from .config import FINALIDADES
from .features import FEATURES, compute_reference, prepare_frame

XGB_PARAMS = dict(
    n_estimators=1500,
    learning_rate=0.04,
    max_depth=5,
    subsample=0.8,
    colsample_bytree=0.85,
    min_child_weight=5,
    reg_lambda=2.0,
    tree_method="hist",
    early_stopping_rounds=60,
    n_jobs=2,
    random_state=42,
)


class ModelIncompatibleError(ValueError):
    """Os arquivos do modelo não correspondem ao conjunto de features do código atual."""


@dataclass
class PricingModel:
    """Modelo de R$/m² (alvo = ln(preço/m²)) para uma finalidade (venda ou aluguel)."""

    finalidade: str
    booster: XGBRegressor
    meta: dict
    _shap: object = field(default=None, repr=False)

    @property
    def sigma(self) -> float:
        return float(self.meta["sigma"])

    @property
    def version(self) -> str:
        return self.meta["version"]

    @property
    def reference(self) -> dict:
        return self.meta["reference"]

    def predict_log(self, X: pd.DataFrame) -> np.ndarray:
        return self.booster.predict(X[FEATURES])

    # --- persistência ---------------------------------------------------------------------------
    def save(self, model_dir: Path) -> None:
        model_dir.mkdir(parents=True, exist_ok=True)
        self.booster.save_model(model_dir / f"{self.finalidade}.json")
        (model_dir / f"{self.finalidade}.meta.json").write_text(
            json.dumps(self.meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    @classmethod
    def load(cls, model_dir: Path, finalidade: str) -> "PricingModel":
        path, meta_path = model_dir / f"{finalidade}.json", model_dir / f"{finalidade}.meta.json"
        if not path.exists() or not meta_path.exists():
            raise FileNotFoundError(f"Modelo '{finalidade}' não encontrado em {model_dir}. Rode: python -m fairrent_engine.train")
        booster = XGBRegressor()
        booster.load_model(path)
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        # Par .json/.meta.json de treinos diferentes (ou de uma versão antiga do código) só falharia
        # mais tarde, em cada requisição, com 500. Melhor recusar já na carga.
        booster_features = list(booster.get_booster().feature_names or [])
        if meta.get("features") != FEATURES or booster_features != FEATURES:
            raise ModelIncompatibleError(
                f"Modelo '{finalidade}' em {model_dir} foi treinado com outro conjunto de features "
                f"(modelo: {booster_features}; meta: {meta.get('features')}; código: {FEATURES}). "
                "Retreine: python -m fairrent_engine.train"
            )
        return cls(finalidade, booster, meta)


def train_model(df: pd.DataFrame, finalidade: str, source: str = "synthetic", seed: int = 42,
                valid_frac: float = 0.2) -> PricingModel:
    """Treina o XGBoost para uma finalidade e calibra o erro-padrão dos resíduos (σ)."""
    t0 = time.time()
    d = df[df["finalidade"] == finalidade].copy() if "finalidade" in df.columns else df.copy()
    d = d[(d["preco_anunciado"] > 0) & (d["area_util"] > 0)].reset_index(drop=True)
    if len(d) < 200:
        raise ValueError(f"Poucos dados para treinar '{finalidade}': {len(d)} linhas (mín. 200)")

    reference = compute_reference(d)
    X, _ = prepare_frame(d, reference)
    y = np.log(d["preco_anunciado"].to_numpy() / X["area_util"].to_numpy())

    rng = np.random.default_rng(seed)
    idx = rng.permutation(len(d))
    n_val = int(len(d) * valid_frac)
    va, tr = idx[:n_val], idx[n_val:]

    model = XGBRegressor(**{**XGB_PARAMS, "random_state": seed})
    model.fit(X.iloc[tr], y[tr], eval_set=[(X.iloc[va], y[va])], verbose=False)

    pred_va = model.predict(X.iloc[va])
    resid = y[va] - pred_va
    mad = float(np.median(np.abs(resid - np.median(resid))))
    sigma_robust = 1.4826 * mad
    sigma_std = float(np.std(resid))
    price_m2_va = np.exp(y[va])
    mae_m2 = float(np.mean(np.abs(np.exp(pred_va) - price_m2_va)))
    mape = float(np.mean(np.abs(np.exp(pred_va) / price_m2_va - 1)) * 100)
    ss_res = float(np.sum((y[va] - pred_va) ** 2))
    ss_tot = float(np.sum((y[va] - y[va].mean()) ** 2))
    metrics = {
        "r2_log": round(1 - ss_res / ss_tot, 4),
        "mae_per_m2": round(mae_m2, 2),
        "mape_pct": round(mape, 2),
        "share_within_10pct": round(float(np.mean(np.abs(np.exp(resid) - 1) <= 0.10)), 4),
        "best_iteration": int(getattr(model, "best_iteration", model.n_estimators)),
    }

    ranges = {f: [float(X[f].min()), float(X[f].max())] for f in FEATURES}
    stamp = datetime.now(timezone.utc)
    meta = {
        "version": f"{__version__}+{finalidade}.{stamp:%Y%m%d}",
        "finalidade": finalidade,
        "trained_at": stamp.isoformat(timespec="seconds"),
        "data_source": source,
        "n_train": int(len(tr)),
        "n_valid": int(len(va)),
        "features": FEATURES,
        "target": "ln(preco_por_m2)",
        "sigma": round(max(sigma_robust, 0.02), 5),   # erro-padrão (escala log) usado no resíduo normalizado
        "sigma_std": round(sigma_std, 5),
        "metrics": metrics,
        "feature_ranges": ranges,
        "reference": reference,
        "train_seconds": round(time.time() - t0, 1),
    }
    return PricingModel(finalidade, model, meta)


class ModelRegistry:
    """Carrega e serve os modelos de todas as finalidades."""

    def __init__(self, models: dict[str, PricingModel]):
        self.models = models

    @classmethod
    def load(cls, model_dir: Path, finalidades=FINALIDADES) -> "ModelRegistry":
        return cls({f: PricingModel.load(model_dir, f) for f in finalidades})

    def get(self, finalidade: str) -> PricingModel:
        try:
            return self.models[finalidade]
        except KeyError as e:
            raise KeyError(f"Finalidade sem modelo: {finalidade}") from e

    def info(self) -> dict:
        return {
            f: {k: m.meta[k] for k in ("version", "trained_at", "data_source", "n_train", "n_valid", "sigma", "metrics")}
            for f, m in self.models.items()
        }
