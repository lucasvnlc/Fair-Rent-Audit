# Motor de IA do FairRent Audit (FastAPI + XGBoost + SHAP).
# Contexto de build: ./engine
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    MODEL_DIR=/app/models

# XGBoost precisa do runtime OpenMP.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY fairrent_engine ./fairrent_engine

# Treina no build com dados SINTÉTICOS (~5 s) para a imagem subir pronta.
# Com dados reais: monte um volume em /app/models com os modelos treinados
# (python -m fairrent_engine.train --csv historico.csv) — o --if-missing respeita o que já existir.
RUN python -m fairrent_engine.train --if-missing

RUN useradd --system --uid 10001 --no-create-home app && chown -R app /app
USER app

EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=4s --start-period=20s --retries=6 \
    CMD python -c "import json,urllib.request,sys; sys.exit(0 if json.load(urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3))['status']=='ok' else 1)"

CMD ["uvicorn", "fairrent_engine.app:app", "--host", "0.0.0.0", "--port", "8000"]
