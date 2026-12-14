"""Contratos (Pydantic v2) da API do motor."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Finalidade = Literal["venda", "aluguel"]
Status = Literal["SUBAVALIADO", "PRECO_JUSTO", "SUPERAVALIADO"]


class ContextoBairro(BaseModel):
    """Métricas históricas do bairro vindas do banco (`bairros_metricas`). Opcional."""

    preco_m2_medio: float | None = Field(None, gt=0)
    condominio_m2_medio: float | None = Field(None, ge=0)


class PropertyIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    property_id: str | None = Field(None, max_length=64)
    finalidade: Finalidade = "venda"
    tipo_imovel: Literal["apartamento", "casa"] = "apartamento"
    bairro: str | None = Field(None, max_length=80)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    area_util: float = Field(gt=10, le=5000, description="m²")
    quartos: int = Field(0, ge=0, le=20)
    suites: int = Field(0, ge=0, le=20)
    banheiros: int | None = Field(None, ge=0, le=20)
    vagas_garagem: int = Field(0, ge=0, le=20)
    andar: int | None = Field(None, ge=0, le=120)
    tem_elevador: bool | None = None
    idade_predio: float | None = Field(None, ge=0, le=150)
    taxa_condominio: float = Field(0, ge=0, le=100_000, description="R$/mês")
    preco_anunciado: float = Field(gt=0, description="R$ (venda) ou R$/mês (aluguel)")
    contexto_bairro: ContextoBairro | None = None


class BatchIn(BaseModel):
    items: list[PropertyIn] = Field(min_length=1)


class ShapItem(BaseModel):
    feature: str
    label: str
    impact_value: float = Field(description="Contribuição em R$ no preço total (aditiva até o valor justo)")
    impact_per_m2: float
    impact_pct: float = Field(description="Efeito multiplicativo isolado no R$/m², em %")
    shap_value: float = Field(description="φ em escala log (valor SHAP bruto agrupado)")
    direction: Literal["aumenta", "reduz", "neutro"]
    value_label: str
    description: str


class LocationContext(BaseModel):
    neighborhood: str
    neighborhood_avg_m2: float | None
    asking_vs_neighborhood_pct: float | None = None
    fair_vs_neighborhood_pct: float | None = None
    dist_metro_km: float | None = None
    nearest_metro: str | None = None


class Baseline(BaseModel):
    price_per_m2: float
    price_total: float
    note: str


class Interval(BaseModel):
    confidence: float
    low: float
    high: float


class ModelInfo(BaseModel):
    version: str
    sigma: float
    shap_backend: str


class AuditOut(BaseModel):
    # --- contrato principal (/api/v1/audit-property) ---
    property_id: str | None
    asking_price: float
    estimated_fair_price: float
    price_per_m2_actual: float
    price_per_m2_estimated: float
    status: Status
    anomaly_percentage: float
    score_opportunity: int = Field(ge=0, le=100)
    shap_explanations: list[ShapItem]
    location_context: LocationContext
    # --- extras ---
    finalidade: Finalidade
    residual_normalized: float
    severity: Literal["nenhuma", "leve", "moderada", "forte"]
    fair_price_interval: Interval
    baseline: Baseline
    explanation_text: str
    caveats: list[str]
    warnings: list[str]
    model: ModelInfo
