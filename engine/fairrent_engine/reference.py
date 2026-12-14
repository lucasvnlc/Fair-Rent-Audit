"""Dados de referência da região piloto (São Paulo/SP).

ATENÇÃO: valores de preço, estações e avenidas são *ilustrativos* — servem para gerar o
dataset sintético de demonstração. Em produção, substitua por dados reais (ver README,
seção "Usando dados reais").
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Bairro:
    slug: str
    nome: str
    lat: float
    lon: float
    venda_m2: float      # R$/m² típico de venda
    aluguel_m2: float    # R$/m²/mês típico de aluguel
    condo_m2: float      # R$/m²/mês típico de condomínio (apartamentos)
    raio_km: float       # dispersão espacial dos imóveis em torno do centro
    perc_casas: float    # proporção de casas no bairro
    peso: float = 1.0    # popularidade relativa (probabilidade de amostragem)


BAIRROS: list[Bairro] = [
    Bairro("centro", "Centro", -23.5489, -46.6388, 7100, 36, 10.5, 1.0, 0.02, 1.2),
    Bairro("pinheiros", "Pinheiros", -23.5670, -46.6920, 14500, 62, 14.0, 1.0, 0.15, 1.3),
    Bairro("vila-madalena", "Vila Madalena", -23.5540, -46.6910, 13800, 58, 13.0, 0.9, 0.20, 1.0),
    Bairro("itaim-bibi", "Itaim Bibi", -23.5850, -46.6770, 17500, 72, 16.5, 1.0, 0.08, 1.2),
    Bairro("moema", "Moema", -23.6000, -46.6670, 15800, 66, 15.0, 1.1, 0.12, 1.2),
    Bairro("vila-mariana", "Vila Mariana", -23.5890, -46.6340, 11800, 52, 12.5, 1.2, 0.15, 1.3),
    Bairro("perdizes", "Perdizes", -23.5330, -46.6780, 11500, 50, 12.0, 1.1, 0.12, 1.0),
    Bairro("higienopolis", "Higienópolis", -23.5450, -46.6580, 12500, 55, 13.5, 0.8, 0.05, 0.8),
    Bairro("tatuape", "Tatuapé", -23.5400, -46.5770, 9800, 44, 10.5, 1.3, 0.20, 1.1),
    Bairro("santana", "Santana", -23.4990, -46.6250, 8500, 38, 9.5, 1.3, 0.20, 0.9),
    Bairro("mooca", "Mooca", -23.5580, -46.5990, 8200, 36, 9.0, 1.3, 0.25, 0.9),
    Bairro("butanta", "Butantã", -23.5720, -46.7120, 9500, 42, 10.0, 1.3, 0.35, 0.8),
    Bairro("lapa", "Lapa", -23.5210, -46.7050, 8900, 40, 9.8, 1.2, 0.25, 0.9),
    Bairro("saude", "Saúde", -23.6200, -46.6330, 9000, 40, 9.5, 1.2, 0.25, 0.8),
]

BAIRRO_BY_SLUG = {b.slug: b for b in BAIRROS}

# Praça da Sé — marco zero usado em dist_centro_km.
CENTRO_REF = (-23.5503, -46.6340)

# Estações de metrô (coordenadas aproximadas).
METRO_STATIONS: list[tuple[str, float, float]] = [
    ("Sé", -23.5502, -46.6339),
    ("República", -23.5440, -46.6428),
    ("Consolação", -23.5575, -46.6606),
    ("Trianon-Masp", -23.5617, -46.6560),
    ("Brigadeiro", -23.5703, -46.6458),
    ("Paraíso", -23.5885, -46.6416),
    ("Vila Mariana", -23.5895, -46.6342),
    ("Santa Cruz", -23.5993, -46.6367),
    ("Saúde", -23.6178, -46.6341),
    ("Higienópolis-Mackenzie", -23.5465, -46.6513),
    ("Faria Lima", -23.5677, -46.6921),
    ("Pinheiros", -23.5669, -46.7019),
    ("Vila Madalena", -23.5465, -46.6910),
    ("Butantã", -23.5719, -46.7089),
    ("Tatuapé", -23.5405, -46.5767),
    ("Belém", -23.5440, -46.5850),
    ("Santana", -23.4987, -46.6253),
    ("Carandiru", -23.5105, -46.6250),
    ("Barra Funda", -23.5256, -46.6671),
    ("Marechal Deodoro", -23.5358, -46.6531),
    ("Clínicas", -23.5555, -46.6700),
    ("AACD-Servidor", -23.5985, -46.6425),
    ("Moema (Eucaliptos)", -23.6020, -46.6650),
    ("Brás", -23.5470, -46.6160),
    ("Pedro II", -23.5500, -46.6280),
    ("Mooca", -23.5600, -46.5995),
    ("Lapa", -23.5214, -46.7019),
]

# Avenidas principais como polilinhas (lat, lon) — aproximadas.
AVENIDAS: dict[str, list[tuple[float, float]]] = {
    "Av. Paulista": [(-23.5561, -46.6624), (-23.5680, -46.6500), (-23.5760, -46.6441)],
    "Av. Brig. Faria Lima": [(-23.5640, -46.6930), (-23.5780, -46.6880), (-23.5950, -46.6800)],
    "Av. Rebouças": [(-23.5420, -46.6760), (-23.5600, -46.6830), (-23.5740, -46.6900)],
    "Av. 23 de Maio": [(-23.5450, -46.6420), (-23.5700, -46.6520), (-23.5950, -46.6560)],
    "Av. Celso Garcia": [(-23.5420, -46.6180), (-23.5400, -46.5900), (-23.5410, -46.5600)],
    "Av. Santo Amaro": [(-23.5990, -46.6730), (-23.6350, -46.7000)],
    "Av. Cruzeiro do Sul": [(-23.5160, -46.6250), (-23.5000, -46.6240)],
}


def nearest_bairro(lat: float, lon: float) -> Bairro:
    """Bairro cujo centro está mais próximo (usado quando o payload não informa o bairro)."""
    best, best_d = BAIRROS[0], float("inf")
    for b in BAIRROS:
        d = (b.lat - lat) ** 2 + ((b.lon - lon) * 0.92) ** 2
        if d < best_d:
            best, best_d = b, d
    return best
