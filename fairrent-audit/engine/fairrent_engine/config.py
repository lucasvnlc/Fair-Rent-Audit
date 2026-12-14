"""Configuração do motor via variáveis de ambiente."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# Onde ficam os modelos treinados (um .json do XGBoost + um .meta.json por finalidade).
MODEL_DIR = Path(os.getenv("MODEL_DIR", ROOT / "models"))

# Variação (em %) entre preço anunciado e valor justo a partir da qual se ativa o alerta.
ANOMALY_THRESHOLD_PCT = float(os.getenv("ANOMALY_THRESHOLD_PCT", "10"))

# |resíduo normalizado| acima disso é marcado como outlier estatístico forte.
STRONG_Z = float(os.getenv("STRONG_Z", "2.0"))

# Se definido, exige o header X-Engine-Key nas rotas /v1 (comunicação serviço-a-serviço).
ENGINE_API_KEY = os.getenv("ENGINE_API_KEY") or None

# Limite de itens por chamada em lote.
MAX_BATCH = int(os.getenv("MAX_BATCH", "500"))

FINALIDADES = ("venda", "aluguel")
