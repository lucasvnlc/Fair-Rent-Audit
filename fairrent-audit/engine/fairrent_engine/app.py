"""API HTTP/JSON do motor (FastAPI). Consumida pelo backend Node/Express."""
from __future__ import annotations

import secrets
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Header, HTTPException, Request

from . import __version__, config
from .audit import audit_batch
from .explain import get_backend
from .model import ModelIncompatibleError, ModelRegistry
from .schemas import AuditOut, BatchIn, PropertyIn


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.registry = None
    app.state.load_error = None
    try:
        app.state.registry = ModelRegistry.load(config.MODEL_DIR)
        for m in app.state.registry.models.values():  # aquece o explainer (1ª chamada fica rápida)
            get_backend(m)
    except (FileNotFoundError, ModelIncompatibleError) as e:  # /health fica "degraded" e /v1 responde 503
        app.state.load_error = str(e)
    yield


app = FastAPI(
    title="FairRent Engine",
    version=__version__,
    description="Motor de precificação hedônica (XGBoost) com explicabilidade SHAP.",
    lifespan=lifespan,
)


def require_key(x_engine_key: str | None = Header(default=None)):
    if config.ENGINE_API_KEY and not (x_engine_key and secrets.compare_digest(x_engine_key, config.ENGINE_API_KEY)):
        raise HTTPException(status_code=401, detail="X-Engine-Key inválida")


def require_registry(request: Request) -> ModelRegistry:
    reg = request.app.state.registry
    if reg is None:
        raise HTTPException(status_code=503, detail=request.app.state.load_error or "Modelos não carregados")
    return reg


@app.get("/health")
def health(request: Request):
    reg = request.app.state.registry
    return {
        "status": "ok" if reg else "degraded",
        "version": __version__,
        "threshold_pct": config.ANOMALY_THRESHOLD_PCT,
        "models": {f: m.version for f, m in reg.models.items()} if reg else {},
        "shap_backend": next((m._shap.name for m in reg.models.values() if m._shap), None) if reg else None,
        "error": request.app.state.load_error,
    }


@app.get("/v1/model/info", dependencies=[Depends(require_key)])
def model_info(reg: ModelRegistry = Depends(require_registry)):
    return reg.info()


@app.post("/v1/audit", response_model=AuditOut, dependencies=[Depends(require_key)])
def audit_one(item: PropertyIn, reg: ModelRegistry = Depends(require_registry)):
    return audit_batch(reg, [item])[0]


@app.post("/v1/audit/batch", dependencies=[Depends(require_key)])
def audit_many(body: BatchIn, reg: ModelRegistry = Depends(require_registry)):
    if len(body.items) > config.MAX_BATCH:
        raise HTTPException(status_code=413, detail=f"Máximo de {config.MAX_BATCH} itens por lote")
    results = audit_batch(reg, body.items)
    return {"count": len(results), "results": [AuditOut(**r).model_dump() for r in results]}
