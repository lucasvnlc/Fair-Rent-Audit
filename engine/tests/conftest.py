import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fairrent_engine import config  # noqa: E402
from fairrent_engine.model import ModelRegistry, train_model  # noqa: E402
from fairrent_engine.synthetic import generate_market  # noqa: E402


@pytest.fixture(scope="session")
def model_dir(tmp_path_factory):
    d = tmp_path_factory.mktemp("models")
    for i, fin in enumerate(("venda", "aluguel")):
        train_model(generate_market(9000, fin, seed=10 + i), fin).save(d)
    return d


@pytest.fixture(scope="session")
def registry(model_dir):
    return ModelRegistry.load(model_dir)


@pytest.fixture()
def base_property():
    return dict(
        property_id="T-1", finalidade="venda", tipo_imovel="apartamento", bairro="Pinheiros",
        latitude=-23.5670, longitude=-46.6920, area_util=70, quartos=2, suites=1, vagas_garagem=1,
        andar=8, tem_elevador=True, idade_predio=15, taxa_condominio=980, preco_anunciado=900000,
    )


@pytest.fixture()
def client(model_dir, monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setattr(config, "MODEL_DIR", model_dir)
    from fairrent_engine.app import app

    with TestClient(app) as c:
        yield c
