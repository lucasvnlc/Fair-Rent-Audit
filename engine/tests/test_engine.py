import math

import numpy as np
import pandas as pd
import pytest

from fairrent_engine import config
from fairrent_engine.audit import _phi, audit_batch, classify, severity
from fairrent_engine.explain import GROUPS, fmt_brl, fmt_num, fmt_pct, log_mean
from fairrent_engine.features import FEATURES, compute_reference, prepare_frame
from fairrent_engine.schemas import PropertyIn
from fairrent_engine.synthetic import generate_market


def P(base, **over):
    return PropertyIn(**{**base, **over})


# ---------------------------------------------------------------- features ------------------------
def test_prepare_frame_fills_optional_fields_and_casa_rules():
    df = generate_market(500, "venda", seed=1)
    ref = compute_reference(df)
    raw = pd.DataFrame([
        {"latitude": -23.56, "longitude": -46.69, "area_util": 120, "tipo_imovel": "casa", "andar": 7, "tem_elevador": True},
    ])
    X, aux = prepare_frame(raw, ref)
    assert list(X.columns) == FEATURES
    assert X.loc[0, "andar"] == 0 and X.loc[0, "tem_elevador"] == 0 and X.loc[0, "tipo_casa"] == 1
    assert not X.isna().any().any()
    assert aux.loc[0, "bairro_nome"]


def test_prepare_frame_rejects_missing_geo():
    ref = compute_reference(generate_market(300, "venda", seed=1))
    with pytest.raises(ValueError):
        prepare_frame(pd.DataFrame([{"latitude": None, "longitude": -46.6, "area_util": 50}]), ref)


def test_groups_cover_every_feature_exactly_once():
    cols = [c for v in GROUPS.values() for c in v]
    assert sorted(cols) == sorted(FEATURES)


# ---------------------------------------------------------------- matemática ----------------------
def test_log_mean_is_between_inputs_and_handles_equal():
    a, b = np.array([200.0, 100.0]), np.array([100.0, 100.0])
    lm = log_mean(a, b)
    assert 100 < lm[0] < 200
    assert lm[1] == pytest.approx(100.0)


@pytest.mark.parametrize("pct,expected", [(-10, "SUBAVALIADO"), (-9.99, "PRECO_JUSTO"), (0, "PRECO_JUSTO"),
                                         (9.99, "PRECO_JUSTO"), (10, "SUPERAVALIADO"), (-35, "SUBAVALIADO")])
def test_classify_threshold(pct, expected):
    assert classify(pct, threshold=10) == expected


def test_score_matches_spec_example_and_is_monotonic():
    # exemplo da especificação: -13,46% com σ≈0,12 → z≈-1,2 → score 88
    z = -1.2
    assert round(100 * _phi(-z)) == 88          # score = 100·Φ(−z)
    assert _phi(-(-2.0)) > _phi(-(-1.0)) > _phi(-0.0) > _phi(-1.0)   # quanto mais barato, maior o score


def test_severity_levels():
    assert severity("PRECO_JUSTO", 3) == "nenhuma"
    assert severity("SUBAVALIADO", -0.5) == "leve"
    assert severity("SUBAVALIADO", -1.4) == "moderada"
    assert severity("SUPERAVALIADO", 2.4) == "forte"


# ---------------------------------------------------------------- auditoria -----------------------
def test_audit_contract_and_internal_consistency(registry, base_property):
    r = audit_batch(registry, [P(base_property)])[0]
    for k in ("property_id", "asking_price", "estimated_fair_price", "price_per_m2_actual", "price_per_m2_estimated",
              "status", "anomaly_percentage", "score_opportunity", "shap_explanations", "location_context"):
        assert k in r
    area = 70
    assert r["price_per_m2_actual"] == pytest.approx(r["asking_price"] / area, abs=0.01)
    assert r["price_per_m2_estimated"] == pytest.approx(r["estimated_fair_price"] / area, abs=0.02)
    expected_pct = (r["asking_price"] - r["estimated_fair_price"]) / r["estimated_fair_price"] * 100
    assert r["anomaly_percentage"] == pytest.approx(expected_pct, abs=0.01)
    assert 0 <= r["score_opportunity"] <= 100
    assert r["location_context"]["neighborhood"] == "Pinheiros"
    # distância ao metrô é exposta para a interface ("Estação de metrô mais próxima")
    assert r["location_context"]["dist_metro_km"] >= 0
    assert r["location_context"]["nearest_metro"]


def test_shap_decomposition_is_additive_in_brl(registry, base_property):
    r = audit_batch(registry, [P(base_property), P(base_property, finalidade="aluguel", preco_anunciado=4800, taxa_condominio=980)])
    for res in r:
        total = res["baseline"]["price_total"] + sum(s["impact_value"] for s in res["shap_explanations"])
        assert total == pytest.approx(res["estimated_fair_price"], abs=1.0)   # R$ 1 de tolerância (arredondamento)
        per_m2 = res["baseline"]["price_per_m2"] + sum(s["impact_per_m2"] for s in res["shap_explanations"])
        assert per_m2 == pytest.approx(res["price_per_m2_estimated"], abs=0.5)
        assert {s["feature"] for s in res["shap_explanations"]} == set(GROUPS)


def test_status_follows_price_vs_fair(registry, base_property):
    fair = audit_batch(registry, [P(base_property)])[0]["estimated_fair_price"]
    cheap, ok, dear = audit_batch(registry, [P(base_property, preco_anunciado=round(fair * 0.75)),
                                             P(base_property, preco_anunciado=round(fair * 1.02)),
                                             P(base_property, preco_anunciado=round(fair * 1.35))])
    assert (cheap["status"], ok["status"], dear["status"]) == ("SUBAVALIADO", "PRECO_JUSTO", "SUPERAVALIADO")
    assert cheap["score_opportunity"] > ok["score_opportunity"] > dear["score_opportunity"]
    assert cheap["anomaly_percentage"] < -10 < 10 < dear["anomaly_percentage"]
    assert "abaixo do mercado" in cheap["explanation_text"] and "acima do mercado" in dear["explanation_text"]
    assert cheap["caveats"] and dear["caveats"] and not ok["caveats"]


def test_model_recovers_hedonic_directions(registry, base_property):
    """Ceteris paribus: mais vagas valorizam; condomínio muito acima do padrão e andar sem elevador penalizam."""
    fair = lambda **o: audit_batch(registry, [P(base_property, **o)])[0]["estimated_fair_price"]
    base = fair()
    assert fair(vagas_garagem=3) > base * 1.04
    assert fair(taxa_condominio=2400) < base * 0.97
    assert fair(andar=4, tem_elevador=False) < fair(andar=4, tem_elevador=True)
    assert fair(idade_predio=60) < fair(idade_predio=1)


def test_batch_preserves_order_and_mixes_finalidades(registry, base_property):
    items = [P(base_property, property_id="A"), P(base_property, property_id="B", finalidade="aluguel", preco_anunciado=5000),
             P(base_property, property_id="C", preco_anunciado=1_200_000)]
    res = audit_batch(registry, items)
    assert [r["property_id"] for r in res] == ["A", "B", "C"]
    assert [r["finalidade"] for r in res] == ["venda", "aluguel", "venda"]
    assert res[1]["price_per_m2_estimated"] < 200   # aluguel é R$/m²/mês


def test_out_of_range_inputs_raise_warning(registry, base_property):
    r = audit_batch(registry, [P(base_property, area_util=4000, quartos=6, preco_anunciado=9_000_000)])[0]
    assert r["warnings"]


def test_neighborhood_context_override(registry, base_property):
    r = audit_batch(registry, [P(base_property, contexto_bairro={"preco_m2_medio": 12345.0})])[0]
    assert r["location_context"]["neighborhood_avg_m2"] == 12345.0


# ---------------------------------------------------------------- formatação ----------------------
def test_ptbr_formatting():
    assert fmt_num(1234567.891, 2) == "1.234.567,89"
    assert fmt_brl(6428.57) == "R$ 6.429"
    assert fmt_pct(-13.46, signed=True) == "−13,5%"
    assert fmt_pct(8, signed=True) == "+8,0%"


# ---------------------------------------------------------------- HTTP ----------------------------
def test_http_health_and_audit(client, base_property):
    h = client.get("/health").json()
    assert h["status"] == "ok" and set(h["models"]) == {"venda", "aluguel"}
    r = client.post("/v1/audit", json=base_property)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] in {"SUBAVALIADO", "PRECO_JUSTO", "SUPERAVALIADO"}
    assert body["shap_explanations"][0]["impact_value"] != 0


def test_http_batch_and_validation(client, base_property):
    r = client.post("/v1/audit/batch", json={"items": [base_property, {**base_property, "property_id": "T-2"}]})
    assert r.status_code == 200 and r.json()["count"] == 2
    bad = client.post("/v1/audit", json={**base_property, "area_util": -5})
    assert bad.status_code == 422
    assert client.post("/v1/audit/batch", json={"items": []}).status_code == 422


def test_http_api_key_enforced(client, base_property, monkeypatch):
    monkeypatch.setattr(config, "ENGINE_API_KEY", "segredo")
    assert client.post("/v1/audit", json=base_property).status_code == 401
    assert client.post("/v1/audit", json=base_property, headers={"X-Engine-Key": "segredo"}).status_code == 200
    assert client.get("/health").status_code == 200   # health fica aberto p/ orquestradores


# --- regressão: modelo salvo com outro conjunto de features (par .json/.meta.json que não casa) -------------------
def _corrupt_features(src, dst):
    import json
    import shutil

    shutil.copytree(src, dst)
    p = dst / "venda.meta.json"
    meta = json.loads(p.read_text(encoding="utf-8"))
    meta["features"] = [f for f in meta["features"] if f != "banheiros"] + ["bairro_m2_medio"]
    p.write_text(json.dumps(meta), encoding="utf-8")


def test_load_rejects_incompatible_model(model_dir, tmp_path):
    from fairrent_engine.model import ModelIncompatibleError, ModelRegistry

    bad = tmp_path / "bad"
    _corrupt_features(model_dir, bad)
    with pytest.raises(ModelIncompatibleError, match="fairrent_engine.train"):
        ModelRegistry.load(bad)


def test_http_incompatible_model_degrades_health_and_returns_503(model_dir, tmp_path, monkeypatch, base_property):
    from fastapi.testclient import TestClient

    bad = tmp_path / "bad"
    _corrupt_features(model_dir, bad)
    monkeypatch.setattr(config, "MODEL_DIR", bad)
    from fairrent_engine.app import app

    with TestClient(app) as c:
        h = c.get("/health").json()
        assert h["status"] == "degraded" and "features" in h["error"]
        assert c.post("/v1/audit", json=base_property).status_code == 503
