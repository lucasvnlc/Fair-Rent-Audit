"""Camada XAI: valores SHAP, agrupamento por conceito de negócio, impacto em R$ e %, texto em PT-BR.

Matemática (importante para auditar o que a UI mostra)
------------------------------------------------------
O modelo prevê  ln(R$/m²) = base + Σ φ_i   (propriedade de eficiência do TreeSHAP).
Logo  R$/m² = exp(base) · Π exp(φ_i): cada fator é um *multiplicador* sobre o imóvel "médio".

* impact_pct   = (exp(φ) − 1) · 100  → efeito multiplicativo isolado do fator no R$/m².
* impact_value = L(P, P₀) · φ        → contribuição em R$ no preço TOTAL (área do imóvel fixa),
  onde L(a, b) = (a − b) / (ln a − ln b) é a média logarítmica (decomposição LMDI). Ela é
  exatamente aditiva:  Σ impact_value = preço_justo − preço_base.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .features import FEATURES
from .model import PricingModel

# Conceitos de negócio → colunas do modelo. Valores SHAP são aditivos, então somar é exato.
GROUPS: dict[str, list[str]] = {
    "area_util": ["area_util"],
    "quartos": ["quartos"],
    "suites": ["suites"],
    "banheiros": ["banheiros"],
    "vagas_garagem": ["vagas_garagem"],
    "andar": ["andar", "tem_elevador"],
    "idade_predio": ["idade_predio"],
    "taxa_condominio": ["condominio_rel"],
    "tipo_imovel": ["tipo_casa"],
    "localizacao": ["latitude", "longitude", "dist_centro_km"],
    "proximidade_metro": ["dist_metro_km"],
    "proximidade_avenida": ["dist_avenida_km"],
}
assert sorted(c for cols in GROUPS.values() for c in cols) == sorted(FEATURES)

LABELS = {
    "area_util": "Área útil",
    "quartos": "Quartos",
    "suites": "Suítes",
    "banheiros": "Banheiros",
    "vagas_garagem": "Vagas de garagem",
    "andar": "Andar / elevador",
    "idade_predio": "Idade do imóvel",
    "taxa_condominio": "Condomínio",
    "tipo_imovel": "Tipo de imóvel",
    "localizacao": "Localização",
    "proximidade_metro": "Proximidade do metrô",
    "proximidade_avenida": "Proximidade de avenida",
}
# (artigo + substantivo, plural?) — usado nas frases em linguagem natural.
ARTIGO = {
    "area_util": ("a área útil", False),
    "quartos": ("o número de quartos", False),
    "suites": ("as suítes", True),
    "banheiros": ("os banheiros", True),
    "vagas_garagem": ("as vagas de garagem", True),
    "andar": ("o andar/elevador", False),
    "idade_predio": ("a idade do imóvel", False),
    "taxa_condominio": ("o condomínio", False),
    "tipo_imovel": ("o tipo de imóvel", False),
    "localizacao": ("a localização", False),
    "proximidade_metro": ("a proximidade do metrô", False),
    "proximidade_avenida": ("a proximidade de avenida", False),
}

MIN_PCT_FOR_TEXT = 1.5  # fatores com |impacto| menor que isso não entram na narrativa


# --- formatação pt-BR ------------------------------------------------------------------------------
def fmt_num(x: float, dec: int = 0) -> str:
    s = f"{x:,.{dec}f}"
    return s.replace(",", "§").replace(".", ",").replace("§", ".")


def fmt_brl(x: float, dec: int = 0) -> str:
    return f"R$ {fmt_num(x, dec)}"


def fmt_pct(x: float, signed: bool = False, dec: int = 1) -> str:
    s = fmt_num(abs(x), dec) + "%"
    if signed:
        return ("+" if x >= 0 else "−") + s
    return s if x >= 0 else "−" + s


def fmt_dist(km: float) -> str:
    return f"{int(round(km * 1000 / 10) * 10)} m" if km < 1 else f"{fmt_num(km, 1)} km"


def _plural(n: float, one: str, many: str) -> str:
    return one if int(n) == 1 else many


# --- backend SHAP ----------------------------------------------------------------------------------
class ShapBackend:
    """`shap.TreeExplainer` quando disponível; senão TreeSHAP nativo do XGBoost (mesmos valores exatos)."""

    def __init__(self, model: PricingModel):
        self._model = model
        self.name = "shap.TreeExplainer"
        self._explainer = None
        try:
            import shap

            self._explainer = shap.TreeExplainer(model.booster.get_booster())
        except Exception:  # pragma: no cover — depende de combinação de versões shap/xgboost
            self.name = "xgboost.pred_contribs (TreeSHAP nativo)"

    def explain(self, X: pd.DataFrame) -> tuple[np.ndarray, float]:
        X = X[FEATURES]
        if self._explainer is not None:
            phi = np.asarray(self._explainer.shap_values(X), dtype=float)
            base = float(np.ravel(self._explainer.expected_value)[0])
            return phi, base
        import xgboost as xgb

        contribs = self._model.booster.get_booster().predict(xgb.DMatrix(X), pred_contribs=True)
        return contribs[:, :-1].astype(float), float(contribs[0, -1])


def get_backend(model: PricingModel) -> ShapBackend:
    if model._shap is None:
        model._shap = ShapBackend(model)
    return model._shap


# --- matemática ------------------------------------------------------------------------------------
def log_mean(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    diff = np.log(a) - np.log(b)
    ok = np.abs(diff) > 1e-9
    return np.where(ok, (a - b) / np.where(ok, diff, 1.0), a)


def group_phi(phi: np.ndarray) -> tuple[list[str], np.ndarray]:
    idx = {f: i for i, f in enumerate(FEATURES)}
    keys = list(GROUPS)
    out = np.column_stack([phi[:, [idx[c] for c in GROUPS[k]]].sum(axis=1) for k in keys])
    return keys, out


# --- descrições por fator --------------------------------------------------------------------------
def _describe(key: str, raw: dict, x: dict, aux: dict, ref: dict) -> tuple[str, str]:
    """Retorna (valor_curto, descrição_completa) de um fator para este imóvel."""
    casa = x["tipo_casa"] == 1
    if key == "area_util":
        a, med = x["area_util"], ref.get("area_mediana", x["area_util"])
        diff = a - med
        short = f"{fmt_num(a)} m²"
        if abs(diff) < 3:
            return short, f"Área útil de {short}, próxima à mediana do bairro"
        cmp = "acima" if diff > 0 else "abaixo"
        return short, f"Área útil de {short} ({fmt_num(abs(diff))} m² {cmp} da mediana do bairro)"
    if key == "quartos":
        q = int(x["quartos"])
        if q == 0:
            return "studio", "Studio (sem quarto separado)"
        return str(q), f"{q} {_plural(q, 'quarto', 'quartos')}"
    if key == "suites":
        n = int(x["suites"])
        s = "nenhuma" if n == 0 else str(n)
        return s, "Sem suíte" if n == 0 else f"{n} {_plural(n, 'suíte', 'suítes')}"
    if key == "banheiros":
        n = int(x["banheiros"])
        return str(n), f"{n} {_plural(n, 'banheiro', 'banheiros')}"
    if key == "vagas_garagem":
        n, media = int(x["vagas_garagem"]), ref.get("vagas_media")
        full = "Sem vaga de garagem" if n == 0 else f"{n} {_plural(n, 'vaga', 'vagas')} de garagem"
        extra = f" (média do bairro: {fmt_num(media, 1)})" if media is not None else ""
        return ("nenhuma" if n == 0 else str(n)), full + extra
    if key == "andar":
        if casa:
            return "casa", "Casa — sem efeito de andar/elevador"
        andar, elev = int(x["andar"]), x["tem_elevador"] >= 0.5
        s = f"{andar}º andar {'com' if elev else 'sem'} elevador"
        if not elev and andar >= 3:
            nota = "; subir escadas reduz a atratividade"
        elif elev and andar >= 12:
            nota = "; andar alto costuma valorizar (vista/ruído)"
        elif elev and andar <= 2:
            nota = "; andar baixo costuma ser descontado"
        else:
            nota = ""
        return s, s.capitalize() + nota
    if key == "idade_predio":
        idade = int(x["idade_predio"])
        sujeito = "Casa" if casa else "Prédio"
        if idade <= 2:
            return "novo", "Imóvel novo (até 2 anos)"
        return f"{idade} anos", f"{sujeito} com {idade} anos"
    if key == "taxa_condominio":
        taxa = raw.get("taxa_condominio") or 0
        if taxa <= 0:
            return "sem condomínio", "Sem taxa de condomínio"
        rel = x["condominio_rel"]
        pct = (rel - 1) * 100
        s = f"{fmt_brl(taxa)}/mês"
        full = f"Condomínio de {s} (R$ {fmt_num(aux['condo_m2'], 1)}/m²)"
        if abs(pct) < 5:
            return s, f"{full}, em linha com a mediana do bairro"
        cmp = "acima" if pct > 0 else "abaixo"
        return (f"{s}, {fmt_num(abs(pct))}% {cmp} da mediana do bairro",
                f"{full}, {fmt_num(abs(pct))}% {cmp} da mediana do bairro")
    if key == "tipo_imovel":
        return ("casa", "Casa") if casa else ("apartamento", "Apartamento")
    if key == "localizacao":
        nome = aux["bairro_nome"]
        return nome, f"Localização em {nome} ({fmt_dist(x['dist_centro_km'])} do centro)"
    if key == "proximidade_metro":
        d = x["dist_metro_km"]
        return f"{aux['metro_nome']} a {fmt_dist(d)}", f"Estação {aux['metro_nome']} a {fmt_dist(d)}"
    if key == "proximidade_avenida":
        d = x["dist_avenida_km"]
        return f"{aux['avenida_nome']} a {fmt_dist(d)}", f"{aux['avenida_nome']} a {fmt_dist(d)}"
    return key, key


# --- texto em linguagem natural --------------------------------------------------------------------
def build_text(status: str, anomaly_pct: float, m2_actual: float, m2_est: float, groups: list[dict],
               finalidade: str, base_m2: float | None = None) -> tuple[str, list[str]]:
    unidade = "/m²/mês" if finalidade == "aluguel" else "/m²"
    sig = [g for g in groups if abs(g["impact_pct"]) >= MIN_PCT_FOR_TEXT]
    pos = sorted([g for g in sig if g["impact_pct"] > 0], key=lambda g: -g["impact_pct"])
    neg = sorted([g for g in sig if g["impact_pct"] < 0], key=lambda g: g["impact_pct"])

    if status == "SUBAVALIADO":
        head = (f"Este imóvel está {fmt_num(abs(anomaly_pct), 1)}% abaixo do mercado: o anúncio pede "
                f"{fmt_brl(m2_actual)}{unidade} contra {fmt_brl(m2_est)}{unidade} estimados para um imóvel com essas características.")
    elif status == "SUPERAVALIADO":
        head = (f"Este imóvel está {fmt_num(abs(anomaly_pct), 1)}% acima do mercado: o anúncio pede "
                f"{fmt_brl(m2_actual)}{unidade} contra {fmt_brl(m2_est)}{unidade} estimados para um imóvel com essas características.")
    else:
        head = (f"O preço anunciado ({fmt_brl(m2_actual)}{unidade}) está alinhado ao mercado: variação de "
                f"{fmt_pct(anomaly_pct, signed=True)} sobre o valor justo estimado de {fmt_brl(m2_est)}{unidade}.")

    def verbo(g, sing, plur):
        return plur if ARTIGO[g["feature"]][1] else sing

    parts = [head]
    if pos and neg:
        p, n = pos[0], neg[0]
        parts.append(
            f"Embora {ARTIGO[p['feature']][0]} ({p['value_label']}) {verbo(p, 'valorize', 'valorizem')} o imóvel "
            f"({fmt_pct(p['impact_pct'], True)}), {ARTIGO[n['feature']][0]} ({n['value_label']}) "
            f"{verbo(n, 'pesa', 'pesam')} contra o valor justo ({fmt_pct(n['impact_pct'], True)})."
        )
        extra_pos, extra_neg = pos[1:3], neg[1:3]
    elif pos:
        p = pos[0]
        parts.append(f"{ARTIGO[p['feature']][0].capitalize()} ({p['value_label']}) "
                     f"{verbo(p, 'é o fator que mais valoriza', 'são os fatores que mais valorizam')} o imóvel "
                     f"({fmt_pct(p['impact_pct'], True)}).")
        extra_pos, extra_neg = pos[1:3], []
    elif neg:
        n = neg[0]
        parts.append(f"{ARTIGO[n['feature']][0].capitalize()} ({n['value_label']}) "
                     f"{verbo(n, 'é o fator que mais pesa', 'são os fatores que mais pesam')} contra o valor justo "
                     f"({fmt_pct(n['impact_pct'], True)}).")
        extra_pos, extra_neg = [], neg[1:3]
    else:
        extra_pos = extra_neg = []

    if extra_pos:
        parts.append("Também valorizam: " + "; ".join(
            f"{g['label'].lower()} ({fmt_pct(g['impact_pct'], True)})" for g in extra_pos) + ".")
    if extra_neg:
        parts.append("Também reduzem: " + "; ".join(
            f"{g['label'].lower()} ({fmt_pct(g['impact_pct'], True)})" for g in extra_neg) + ".")

    if base_m2 and (pos or neg):
        parts.append(f"Percentuais medidos sobre o imóvel médio do mercado modelado ({fmt_brl(base_m2)}{unidade}).")

    caveats = {
        "SUBAVALIADO": ["Descontos grandes podem refletir fatores que o modelo não enxerga (estado de conservação, "
                        "pendências documentais, ruído, vista). Confirme antes de decidir."],
        "SUPERAVALIADO": ["O anunciante pode estar precificando diferenciais que o modelo não observa (reforma, "
                          "acabamento, vista). Use a estimativa como referência de negociação."],
        "PRECO_JUSTO": [],
    }[status]
    return " ".join(parts), caveats


# --- API principal ---------------------------------------------------------------------------------
def explain_rows(model: PricingModel, X: pd.DataFrame, aux: pd.DataFrame, raw: list[dict],
                 pred_log: np.ndarray, area: np.ndarray) -> tuple[list[list[dict]], dict]:
    """Retorna (grupos_por_imóvel, meta). `meta['base_price_per_m2']` é um array (um valor por imóvel)."""
    backend = get_backend(model)
    phi, base = backend.explain(X)
    keys, gphi = group_phi(phi)

    err = np.abs(base + phi.sum(axis=1) - pred_log).max()
    if err > 1e-2:  # sanidade: eficiência do SHAP
        raise RuntimeError(f"Valores SHAP não somam à predição (erro máx {err:.4f})")

    # base por linha = predição − Σφ  → a decomposição fecha exatamente (corrige ruído float32 do SHAP)
    base_row = pred_log - phi.sum(axis=1)
    fair_m2 = np.exp(pred_log)
    base_m2 = np.exp(base_row)
    L_total = log_mean(fair_m2 * area, base_m2 * area)
    L_m2 = log_mean(fair_m2, base_m2)

    out: list[list[dict]] = []
    for i in range(len(X)):
        x = X.iloc[i].to_dict()
        a = aux.iloc[i].to_dict()
        ref = model.reference["by_bairro"].get(a["bairro_slug"], {})
        rows = []
        for j, k in enumerate(keys):
            v = float(gphi[i, j])
            short, desc = _describe(k, raw[i], x, a, ref)
            rows.append({
                "feature": k,
                "label": LABELS[k],
                "impact_value": round(float(L_total[i] * v), 2),
                "impact_per_m2": round(float(L_m2[i] * v), 2),
                "impact_pct": round(float((np.exp(v) - 1) * 100), 2),
                "shap_value": round(v, 5),
                "direction": "aumenta" if v > 1e-4 else ("reduz" if v < -1e-4 else "neutro"),
                "value_label": short,
                "description": desc,
            })
        rows.sort(key=lambda r: -abs(r["impact_value"]))
        out.append(rows)
    return out, {"backend": backend.name, "base_price_per_m2": base_m2, "base_log": base_row}
