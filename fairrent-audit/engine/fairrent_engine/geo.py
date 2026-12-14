"""Utilitários geoespaciais vetorizados (sem dependências além do NumPy)."""
from __future__ import annotations

import numpy as np

EARTH_KM = 6371.0088
_LAT0 = -23.55  # latitude de referência para a projeção local (região de São Paulo)


def haversine_km(lat1, lon1, lat2, lon2):
    lat1, lon1, lat2, lon2 = (np.radians(np.asarray(v, dtype=float)) for v in (lat1, lon1, lat2, lon2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_KM * np.arcsin(np.sqrt(a))


def nearest_point(lat, lon, points):
    """Distância (km) e índice do ponto mais próximo. points = [(nome, lat, lon), ...]."""
    lat = np.asarray(lat, dtype=float)
    lon = np.asarray(lon, dtype=float)
    plat = np.array([p[1] for p in points], dtype=float)
    plon = np.array([p[2] for p in points], dtype=float)
    d = haversine_km(lat[:, None], lon[:, None], plat[None, :], plon[None, :])
    idx = d.argmin(axis=1)
    return d[np.arange(len(lat)), idx], idx


def _xy(lat, lon):
    kx = 111.320 * np.cos(np.radians(_LAT0))
    ky = 110.574
    return np.asarray(lon, dtype=float) * kx, np.asarray(lat, dtype=float) * ky


def nearest_polyline(lat, lon, polylines: dict):
    """Distância (km) até a polilinha mais próxima. polylines = {nome: [(lat, lon), ...]}.

    Usa projeção equirretangular local — erro desprezível na escala de uma cidade.
    Retorna (distâncias, lista de nomes).
    """
    px, py = _xy(lat, lon)
    names = list(polylines)
    best = np.full(px.shape, np.inf)
    best_idx = np.zeros(px.shape, dtype=int)
    for k, name in enumerate(names):
        pts = polylines[name]
        for (la1, lo1), (la2, lo2) in zip(pts[:-1], pts[1:]):
            ax, ay = _xy(la1, lo1)
            bx, by = _xy(la2, lo2)
            dx, dy = bx - ax, by - ay
            seg2 = dx * dx + dy * dy
            t = np.clip(((px - ax) * dx + (py - ay) * dy) / seg2, 0.0, 1.0)
            d = np.hypot(px - (ax + t * dx), py - (ay + t * dy))
            better = d < best
            best = np.where(better, d, best)
            best_idx = np.where(better, k, best_idx)
    return best, [names[i] for i in best_idx]
