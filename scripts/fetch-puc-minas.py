#!/usr/bin/env python3
"""Fetch open geospatial data for the PUC Minas Coração Eucarístico campus.

Writes a compact static bundle under public/samples/puc-minas/.
Coordinates in the bundle are SIRGAS 2000 / UTM zone 23S (EPSG:31983).
Names and attributes come only from the source tags; nothing is invented.
"""

from __future__ import annotations

import json
import math
import os
import subprocess
import sys
import time
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT_DIR = os.path.join(ROOT, "public", "samples", "puc-minas")
CACHE = os.path.join(ROOT, ".cache", "puc-minas")
UA = "GeoCAD-Civil-campus-twin/2.4 (https://github.com/sandrolaudares/geocad-civil; PUC Minas research)"

# OSM way amenity=university for the Coração Eucarístico campus.
CAMPUS_WAY = 8665758
# Pad around the campus so streets and the immediate edge stay visible.
PAD_DEG = 0.0012

A = 6378137.0
F = 1 / 298.257222101
K0 = 0.9996
E2 = F * (2 - F)
EP2 = E2 / (1 - E2)
ZONE = 23


def lonlat_to_utm(lon_deg: float, lat_deg: float) -> tuple[float, float]:
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    lon0 = math.radians((ZONE - 1) * 6 - 180 + 3)
    sin = math.sin(lat)
    cos = math.cos(lat)
    tan = math.tan(lat)
    n = A / math.sqrt(1 - E2 * sin * sin)
    t = tan * tan
    c = EP2 * cos * cos
    a = (lon - lon0) * cos
    m = A * (
        (1 - E2 / 4 - 3 * E2 * E2 / 64 - 5 * E2**3 / 256) * lat
        - (3 * E2 / 8 + 3 * E2 * E2 / 32 + 45 * E2**3 / 1024) * math.sin(2 * lat)
        + (15 * E2 * E2 / 256 + 45 * E2**3 / 1024) * math.sin(4 * lat)
        - (35 * E2**3 / 3072) * math.sin(6 * lat)
    )
    x = K0 * n * (a + (1 - t + c) * a**3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * EP2) * a**5 / 120) + 500000
    y = K0 * (
        m
        + n
        * tan
        * (
            a * a / 2
            + (5 - t + 9 * c + 4 * c * c) * a**4 / 24
            + (61 - 58 * t + t * t + 600 * c - 330 * EP2) * a**6 / 720
        )
    )
    if lat_deg < 0:
        y += 10000000
    return x, y


def fetch(url: str, dest: str, data: bytes | None = None, timeout: int = 120, retries: int = 4) -> None:
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    if os.path.exists(dest) and os.path.getsize(dest) > 40 and data is None:
        # Drop truncated or HTML error bodies left by a previous failed run.
        with open(dest, "rb") as fh:
            head = fh.read(32).lstrip()
        if dest.endswith(".json"):
            if head.startswith(b"{"):
                return
            os.remove(dest)
        elif head.startswith(b"<") or dest.endswith(".tif") or dest.endswith(".osm"):
            return
        else:
            os.remove(dest)
    last_err: Exception | None = None
    tmp = dest + ".part"
    for attempt in range(retries):
        try:
            cmd = [
                "curl", "-fsSL", "--http1.1", "-m", str(timeout),
                "-A", UA, "-o", tmp, url,
            ]
            if data is not None:
                cmd.extend(["--data-binary", "@-"])
            subprocess.run(cmd, check=True, input=data, timeout=timeout + 15)
            if not os.path.exists(tmp) or os.path.getsize(tmp) < 20:
                raise RuntimeError(f"empty response from {url}")
            os.replace(tmp, dest)
            return
        except Exception as err:  # noqa: BLE001 — retry any transport failure
            last_err = err
            if os.path.exists(tmp):
                os.remove(tmp)
            time.sleep(min(16, 2 ** attempt))
    raise RuntimeError(f"failed to fetch {url}: {last_err}")


def tags_of(el: ET.Element) -> dict[str, str]:
    return {t.get("k", ""): t.get("v", "") for t in el.findall("tag")}


def pip(x: float, y: float, ring: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i - 1]
        x2, y2 = ring[i]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / ((y2 - y1) or 1e-18) + x1:
            inside = not inside
    return inside


def ring_centroid(ring: list[tuple[float, float]]) -> tuple[float, float]:
    pts = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
    if not pts:
        return 0.0, 0.0
    return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)


def shoelace(ring: list[tuple[float, float]]) -> float:
    if len(ring) < 3:
        return 0.0
    area = 0.0
    for i in range(len(ring)):
        x1, y1 = ring[i - 1]
        x2, y2 = ring[i]
        area += x1 * y2 - x2 * y1
    return abs(area) / 2


def close_ring(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    if pts and pts[0] != pts[-1]:
        return pts + [pts[0]]
    return pts


def project_ring(ring: list[tuple[float, float]]) -> list[list[float]]:
    out = []
    for lon, lat in ring:
        x, y = lonlat_to_utm(lon, lat)
        out.append([round(x, 3), round(y, 3)])
    return out


def way_ring(way: ET.Element, nodes: dict[str, tuple[float, float]]) -> list[tuple[float, float]]:
    pts = []
    for nd in way.findall("nd"):
        p = nodes.get(nd.get("ref", ""))
        if p:
            pts.append(p)
    return pts


def relation_outers(rel: ET.Element, ways: dict[str, ET.Element], nodes: dict[str, tuple[float, float]]) -> list[list[tuple[float, float]]]:
    rings = []
    for mem in rel.findall("member"):
        if mem.get("type") != "way":
            continue
        if mem.get("role") not in ("outer", "", None):
            continue
        way = ways.get(mem.get("ref", ""))
        if way is None:
            continue
        ring = way_ring(way, nodes)
        if len(ring) >= 3:
            rings.append(close_ring(ring))
    return rings


def relation_inners(rel: ET.Element, ways: dict[str, ET.Element], nodes: dict[str, tuple[float, float]]) -> list[list[tuple[float, float]]]:
    rings = []
    for mem in rel.findall("member"):
        if mem.get("type") != "way" or mem.get("role") != "inner":
            continue
        way = ways.get(mem.get("ref", ""))
        if way is None:
            continue
        ring = way_ring(way, nodes)
        if len(ring) >= 3:
            rings.append(close_ring(ring))
    return rings


KEEP_TAGS = (
    "name",
    "name:pt",
    "short_name",
    "ref",
    "building",
    "building:levels",
    "height",
    "amenity",
    "leisure",
    "sport",
    "surface",
    "tourism",
    "natural",
    "landuse",
    "highway",
    "religion",
    "denomination",
    "operator",
    "access",
    "parking",
    "website",
    "addr:street",
    "addr:housenumber",
    "addr:suburb",
    "addr:city",
    "wheelchair",
    "wikidata",
    "wikipedia",
)


def slim_tags(tags: dict[str, str]) -> dict[str, str]:
    return {k: tags[k] for k in KEEP_TAGS if k in tags and tags[k]}


def building_label(tags: dict[str, str], osm_type: str, osm_id: str) -> tuple[str, str]:
    name = (tags.get("name") or tags.get("name:pt") or "").strip()
    ref = (tags.get("ref") or "").strip()
    if name:
        return name, "name"
    if ref:
        return ref, "ref"
    kind = "way" if osm_type == "way" else "relation"
    return f"Edifício sem nome (OSM {kind} {osm_id})", "unnamed"


def parse_height(tags: dict[str, str]) -> tuple[float | None, str]:
    raw = tags.get("height")
    if raw:
        try:
            return float(str(raw).replace("m", "").strip()), "osm-height"
        except ValueError:
            pass
    levels = tags.get("building:levels")
    if levels:
        try:
            return max(3.0, float(levels) * 3.0), "osm-levels"
        except ValueError:
            pass
    return None, "missing"


def wfs_url(layer: str, bbox: tuple[float, float, float, float], start: int, count: int) -> str:
    west, south, east, north = bbox
    # Keep commas and colons raw. The PBH WFS stalls when bbox commas are percent-encoded.
    return (
        "https://bhmap.pbh.gov.br/v2/api/idebhgeo/wfs?"
        "service=WFS&version=1.1.0&request=GetFeature"
        f"&typeName={layer}&outputFormat=application/json&srsName=EPSG:4326"
        f"&bbox={west},{south},{east},{north},EPSG:4326"
        f"&maxFeatures={count}" + (f"&startIndex={start}" if start else "")
    )


def fetch_wfs_tiles(layer: str, bbox: tuple[float, float, float, float], depth: int = 0) -> list[dict]:
    """Fetch a WFS layer by splitting the bbox. startIndex stalls on the PBH contour service."""
    west, south, east, north = bbox
    key = f"{west:.6f}_{south:.6f}_{east:.6f}_{north:.6f}".replace("-", "m").replace(".", "p")
    dest = os.path.join(CACHE, f"tile-{layer.replace(':', '_')}-{key}.json")
    print(f"  tile {layer} {key} depth={depth}", flush=True)
    fetch(wfs_url(layer, bbox, 0, 80), dest, timeout=35, retries=3)
    with open(dest, encoding="utf-8") as fh:
        data = json.load(fh)
    features = data.get("features") or []
    matched = int(data.get("numberMatched") or data.get("totalFeatures") or len(features))
    if matched <= len(features) or depth >= 4:
        return features
    mid_x = (west + east) / 2
    mid_y = (south + north) / 2
    out: list[dict] = []
    for sub in (
        (west, south, mid_x, mid_y),
        (mid_x, south, east, mid_y),
        (west, mid_y, mid_x, north),
        (mid_x, mid_y, east, north),
    ):
        out.extend(fetch_wfs_tiles(layer, sub, depth + 1))
    # Deduplicate by feature id when tiles overlap on shared edges.
    seen = set()
    unique = []
    for feat in out:
        fid = feat.get("id") or json.dumps(feat.get("properties"), sort_keys=True)
        if fid in seen:
            continue
        seen.add(fid)
        unique.append(feat)
    return unique


def fetch_wfs_limited(
    layer: str,
    bbox: tuple[float, float, float, float],
    page: int,
    timeout: int,
    retries: int,
) -> list[dict]:
    features: list[dict] = []
    start = 0
    while True:
        dest = os.path.join(CACHE, f"wfs-{layer.replace(':', '_')}-{start}.json")
        print(f"  {layer} start={start}", flush=True)
        fetch(wfs_url(layer, bbox, start, page), dest, timeout=timeout, retries=retries)
        with open(dest, encoding="utf-8") as fh:
            data = json.load(fh)
        batch = data.get("features") or []
        features.extend(batch)
        matched = data.get("numberMatched") or data.get("totalFeatures") or 0
        start += len(batch)
        if not batch or start >= int(matched) or len(batch) < page:
            break
    return features


def fetch_wfs(layer: str, bbox: tuple[float, float, float, float], page: int = 400) -> list[dict]:
    features: list[dict] = []
    start = 0
    while True:
        dest = os.path.join(CACHE, f"wfs-{layer.replace(':', '_')}-{start}.json")
        print(f"  {layer} start={start}", flush=True)
        fetch(wfs_url(layer, bbox, start, page), dest, timeout=40, retries=6)
        with open(dest, encoding="utf-8") as fh:
            data = json.load(fh)
        batch = data.get("features") or []
        features.extend(batch)
        matched = data.get("numberMatched") or data.get("totalFeatures") or 0
        start += len(batch)
        if not batch or start >= int(matched) or len(batch) < page:
            break
        time.sleep(0.4)
    return features


def geom_rings(geom: dict) -> list[list[tuple[float, float]]]:
    if not geom:
        return []
    gtype = geom.get("type")
    coords = geom.get("coordinates") or []
    rings: list[list[tuple[float, float]]] = []
    if gtype == "Polygon":
        if coords:
            rings.append([(float(p[0]), float(p[1])) for p in coords[0]])
    elif gtype == "MultiPolygon":
        for poly in coords:
            if poly:
                rings.append([(float(p[0]), float(p[1])) for p in poly[0]])
    elif gtype == "LineString":
        rings.append([(float(p[0]), float(p[1])) for p in coords])
    elif gtype == "MultiLineString":
        for line in coords:
            rings.append([(float(p[0]), float(p[1])) for p in line])
    return rings


def point_in_any(lon: float, lat: float, rings: list[list[tuple[float, float]]]) -> bool:
    return any(len(r) >= 3 and pip(lon, lat, r) for r in rings)


def match_pbh(lon: float, lat: float, pbh: list[dict]) -> dict | None:
    best = None
    best_d = 1e9
    for feat in pbh:
        rings = geom_rings(feat.get("geometry") or {})
        if point_in_any(lon, lat, rings):
            return feat
        for ring in rings:
            if not ring:
                continue
            cx, cy = ring_centroid(ring)
            d = (cx - lon) ** 2 + (cy - lat) ** 2
            if d < best_d:
                best_d = d
                best = feat
    # ~25 m in degrees
    if best is not None and best_d < (0.00025**2):
        return best
    return None


def pbh_height(props: dict) -> float | None:
    for key in ("ALT_EST_MODAMDE_MINMDT", "ALT_EST_MAXMDE_MINMDT"):
        val = props.get(key)
        if val is None:
            continue
        try:
            h = float(val)
        except (TypeError, ValueError):
            continue
        if 2.0 <= h <= 80.0:
            return h
    return None


def idw_grid(
    samples: list[tuple[float, float, float]],
    min_e: float,
    min_n: float,
    max_e: float,
    max_n: float,
    cell: float,
) -> dict:
    cols = max(2, int(math.ceil((max_e - min_e) / cell)) + 1)
    rows = max(2, int(math.ceil((max_n - min_n) / cell)) + 1)
    # Spatial hash
    bucket = cell * 8
    index: dict[tuple[int, int], list[tuple[float, float, float]]] = {}
    for e, n, z in samples:
        key = (int(e // bucket), int(n // bucket))
        index.setdefault(key, []).append((e, n, z))
    heights: list[float] = []
    for r in range(rows):
        n = min_n + r * cell
        for c in range(cols):
            e = min_e + c * cell
            ix, iy = int(e // bucket), int(n // bucket)
            cand: list[tuple[float, float, float]] = []
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    cand.extend(index.get((ix + dx, iy + dy), []))
            if not cand:
                cand = samples
            num = 0.0
            den = 0.0
            for se, sn, sz in cand:
                d2 = (se - e) ** 2 + (sn - n) ** 2
                if d2 < 1e-6:
                    num, den = sz, 1.0
                    break
                w = 1.0 / d2
                num += w * sz
                den += w
            heights.append(round(num / den, 2) if den else 0.0)
    zs = [z for z in heights if z]
    return {
        "cell": cell,
        "cols": cols,
        "rows": rows,
        "originE": round(min_e, 3),
        "originN": round(min_n, 3),
        "minZ": min(zs) if zs else 0,
        "maxZ": max(zs) if zs else 0,
        "z": heights,
    }


def feature_record(
    *,
    fid: str,
    kind: str,
    geom_type: str,
    rings_ll: list[list[tuple[float, float]]],
    tags: dict[str, str],
    source: str,
    extra: dict | None = None,
) -> dict:
    rings = [project_ring(close_ring(r) if geom_type == "polygon" else r) for r in rings_ll]
    rec = {
        "id": fid,
        "kind": kind,
        "geom": geom_type,
        "rings": rings,
        "tags": slim_tags(tags),
        "source": source,
    }
    if extra:
        rec.update(extra)
    if rings and rings[0]:
        cx = sum(p[0] for p in rings[0]) / len(rings[0])
        cy = sum(p[1] for p in rings[0]) / len(rings[0])
        rec["centroid"] = [round(cx, 3), round(cy, 3)]
        if geom_type == "polygon":
            rec["areaM2"] = round(sum(shoelace([(p[0], p[1]) for p in ring]) for ring in rings), 1)
    return rec


def classify_area(tags: dict[str, str]) -> str | None:
    if tags.get("leisure") == "swimming_pool" or tags.get("sport") == "swimming":
        return "pool"
    if tags.get("leisure") == "track":
        return "track"
    if tags.get("leisure") in ("pitch", "stadium", "sports_centre") or tags.get("sport"):
        return "pitch"
    if tags.get("amenity") == "parking":
        return "parking"
    if tags.get("leisure") == "park" or tags.get("landuse") in ("grass", "recreation_ground", "village_green") or tags.get("natural") in ("wood", "scrub", "grassland"):
        return "green"
    if tags.get("natural") == "water":
        return "water"
    if tags.get("amenity") == "place_of_worship":
        return "worship"
    return None


def near_ring(e: float, n: float, ring: list[list[float]], margin: float) -> bool:
    for i in range(len(ring)):
        x1, y1 = ring[i - 1]
        x2, y2 = ring[i]
        dx, dy = x2 - x1, y2 - y1
        length2 = dx * dx + dy * dy or 1e-9
        t = max(0.0, min(1.0, ((e - x1) * dx + (n - y1) * dy) / length2))
        if math.hypot(e - (x1 + t * dx), n - (y1 + t * dy)) <= margin:
            return True
    return False


def utm_pip(e: float, n: float, ring: list[list[float]]) -> bool:
    inside = False
    for i in range(len(ring)):
        x1, y1 = ring[i - 1]
        x2, y2 = ring[i]
        if (y1 > n) != (y2 > n) and e < (x2 - x1) * (n - y1) / ((y2 - y1) or 1e-18) + x1:
            inside = not inside
    return inside


def flatten_rings(terrain: dict, pads: list[list[list[float]]]) -> None:
    cols = terrain["cols"]
    rows = terrain["rows"]
    cell = terrain["cell"]
    origin_e = terrain["originE"]
    origin_n = terrain["originN"]
    for ring in pads:
        if len(ring) < 3:
            continue
        es = [p[0] for p in ring]
        ns = [p[1] for p in ring]
        c0 = max(0, int((min(es) - origin_e) / cell) - 1)
        c1 = min(cols - 1, int((max(es) - origin_e) / cell) + 1)
        r0 = max(0, int((min(ns) - origin_n) / cell) - 1)
        r1 = min(rows - 1, int((max(ns) - origin_n) / cell) + 1)
        hits: list[tuple[int, int]] = []
        for r in range(r0, r1 + 1):
            for c in range(c0, c1 + 1):
                e = origin_e + c * cell
                n = origin_n + r * cell
                if utm_pip(e, n, ring) or near_ring(e, n, ring, cell * 0.75):
                    hits.append((c, r))
        if not hits:
            continue
        zs = sorted(terrain["z"][r * cols + c] for c, r in hits)
        base = zs[len(zs) // 2]
        for c, r in hits:
            terrain["z"][r * cols + c] = base
    zs = terrain["z"]
    terrain["minZ"] = min(zs)
    terrain["maxZ"] = max(zs)


def flatten_pads(terrain: dict, buildings: list[dict], areas: list[dict]) -> None:
    """Set terrain under buildings, pitches, the pool and parking to one base elevation per feature."""
    pads: list[list[list[float]]] = []
    for building in buildings:
        pads.extend(building.get("rings") or [])
    for area in areas:
        if area.get("kind") in ("pitch", "pool", "parking", "track"):
            pads.extend(area.get("rings") or [])
    flatten_rings(terrain, pads)
    # Buildings last so a neighbouring pitch or parking pad cannot leave a cell above the floor.
    flatten_rings(terrain, [ring for building in buildings for ring in (building.get("rings") or [])])
    for building in buildings:
        cx, cy = building["centroid"]
        building["baseZ"] = sample_grid(terrain, cx, cy)
    for area in areas:
        cx, cy = area["centroid"]
        area["baseZ"] = sample_grid(terrain, cx, cy)


def sample_grid(terrain: dict, e: float, n: float) -> float:
    fx = (e - terrain["originE"]) / terrain["cell"]
    fy = (n - terrain["originN"]) / terrain["cell"]
    c = max(0, min(terrain["cols"] - 1, int(round(fx))))
    r = max(0, min(terrain["rows"] - 1, int(round(fy))))
    return terrain["z"][r * terrain["cols"] + c]


def sample_anadem(min_e: float, min_n: float, max_e: float, max_n: float) -> dict:
    out = os.path.join(CACHE, "terrain-anadem.json")
    subprocess.run(
        [
            "node",
            os.path.join(ROOT, "scripts", "sample-anadem-campus.mjs"),
            "https://metadados.snirh.gov.br/files/anadem_v1_tiles/anadem_v1_23K.tif",
            out,
            str(min_e),
            str(min_n),
            str(max_e),
            str(max_n),
            "5",
        ],
        check=True,
        cwd=ROOT,
    )
    with open(out, encoding="utf-8") as fh:
        return json.load(fh)


def sample_copernicus(min_e: float, min_n: float, max_e: float, max_n: float) -> dict:
    tif = os.path.join(CACHE, "copernicus-glo30-s20-w044.tif")
    url = (
        "https://copernicus-dem-30m.s3.amazonaws.com/"
        "Copernicus_DSM_COG_10_S20_00_W044_00_DEM/Copernicus_DSM_COG_10_S20_00_W044_00_DEM.tif"
    )
    fetch(url, tif, timeout=180, retries=4)
    out = os.path.join(CACHE, "terrain-copernicus.json")
    subprocess.run(
        [
            "node",
            os.path.join(ROOT, "scripts", "sample-copernicus-campus.mjs"),
            tif,
            out,
            str(min_e),
            str(min_n),
            str(max_e),
            str(max_n),
            "10",
        ],
        check=True,
        cwd=ROOT,
    )
    with open(out, encoding="utf-8") as fh:
        return json.load(fh)


def terrain_source_record(kind: str, fetched_at: str) -> dict:
    if kind == "anadem":
        return {
            "layer": "terrain",
            "source": "ANADEM v1 — modelo digital de terreno da América do Sul",
            "via": "https://metadados.snirh.gov.br/files/anadem_v1_tiles/anadem_v1_23K.tif",
            "license": "Uso livre com atribuição (ANA / UFRGS-IPH)",
            "attribution": "ANADEM, UFRGS-IPH e Agência Nacional de Águas e Saneamento Básico",
            "date": "ANADEM v1; tile 23K sampled " + fetched_at,
            "fetched": fetched_at,
            "surveyed": "reconstructed",
            "note": "Bare-earth DTM at 30 m, vegetation bias removed from Copernicus GLO-30. Used because the PBH contour WFS did not complete.",
        }
    if kind == "pbh-curvas-1m":
        return {
            "layer": "terrain",
            "source": "Prefeitura de Belo Horizonte / Prodabel — Curva de Nível de 1 m",
            "via": "https://bhmap.pbh.gov.br/v2/api/idebhgeo/wfs (ide_bhgeo:CURVA_NIVEL_SEGMENTADA_1M)",
            "license": "Creative Commons Attribution (CC BY)",
            "attribution": "Prefeitura de Belo Horizonte, Prodabel",
            "date": "municipal 1 m contours; WFS extract " + fetched_at,
            "fetched": fetched_at,
            "surveyed": "surveyed",
            "note": "Grid interpolated at 5 m from contour vertices, then flattened under buildings, pitches, the pool and parking.",
        }
    return {
        "layer": "terrain",
        "source": "Copernicus DEM GLO-30",
        "via": "https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_S20_00_W044_00_DEM/",
        "license": "Copernicus DEM licence (free, with attribution)",
        "attribution": "© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved",
        "date": "GLO-30 public release; tile S20 W044 sampled " + fetched_at,
        "fetched": fetched_at,
        "surveyed": "reconstructed",
        "note": "30 m digital surface model. Heights include vegetation and roofs, unlike a bare-earth MDT.",
    }


def main() -> int:
    os.makedirs(CACHE, exist_ok=True)
    os.makedirs(OUT_DIR, exist_ok=True)
    fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    campus_path = os.path.join(CACHE, "campus-way.osm")
    fetch(f"https://api.openstreetmap.org/api/0.6/way/{CAMPUS_WAY}/full", campus_path)
    campus_root = ET.parse(campus_path).getroot()
    campus_nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat"))) for n in campus_root.findall("node")}
    campus_way = campus_root.find("way")
    if campus_way is None:
        raise RuntimeError("campus way missing")
    campus_tags = tags_of(campus_way)
    campus_ring = close_ring(way_ring(campus_way, campus_nodes))
    lons = [p[0] for p in campus_ring]
    lats = [p[1] for p in campus_ring]
    bbox = (min(lons) - PAD_DEG, min(lats) - PAD_DEG, max(lons) + PAD_DEG, max(lats) + PAD_DEG)

    map_path = os.path.join(CACHE, "osm-map.osm")
    west, south, east, north = bbox
    fetch(f"https://api.openstreetmap.org/api/0.6/map?bbox={west},{south},{east},{north}", map_path, timeout=180)
    osm = ET.parse(map_path).getroot()
    nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat"))) for n in osm.findall("node")}
    ways = {w.get("id"): w for w in osm.findall("way")}
    osm_ts = None
    for node in osm.findall("node"):
        ts = node.get("timestamp")
        if ts and (osm_ts is None or ts > osm_ts):
            osm_ts = ts

    print("fetching PBH EDIFICACAO…", flush=True)
    pbh_buildings = fetch_wfs("ide_bhgeo:EDIFICACAO", bbox, page=300)
    print(f"  PBH buildings in bbox: {len(pbh_buildings)}", flush=True)
    print("fetching PBH 1 m contours…", flush=True)
    contours: list[dict] = []
    contour_error = None
    try:
        # Small pages: this layer stalls on large GetFeature responses.
        contours = fetch_wfs_tiles("ide_bhgeo:CURVA_NIVEL_SEGMENTADA_1M", bbox)
        print(f"  contour segments: {len(contours)}", flush=True)
    except Exception as err:  # noqa: BLE001 — fall back to Copernicus if the municipal WFS stalls
        contour_error = "PBH WFS GetFeature for CURVA_NIVEL_SEGMENTADA_1M timed out"
        print(f"  contour WFS unavailable: {contour_error}", flush=True)

    buildings = []
    areas = []
    paths = []
    trees = []

    def inside_campus_ll(ring: list[tuple[float, float]]) -> bool:
        if not ring:
            return False
        cx, cy = ring_centroid(ring)
        if pip(cx, cy, campus_ring):
            return True
        return any(pip(p[0], p[1], campus_ring) for p in ring[:: max(1, len(ring) // 6)])

    # Buildings: ways and multipolygon relations whose footprint sits on the campus.
    for way in osm.findall("way"):
        tags = tags_of(way)
        ring = way_ring(way, nodes)
        if "building" in tags and len(ring) >= 3 and inside_campus_ll(ring):
            label, label_kind = building_label(tags, "way", way.get("id", ""))
            height, height_src = parse_height(tags)
            lon, lat = ring_centroid(ring)
            pbh = match_pbh(lon, lat, pbh_buildings)
            pbh_h = pbh_height(pbh.get("properties") or {}) if pbh else None
            estimated = False
            if height is None and pbh_h is not None:
                height = pbh_h
                height_src = "pbh-alt-est"
                estimated = True
            if height is None:
                height = 8.0
                height_src = "default"
                estimated = True
            elif height_src == "osm-levels":
                estimated = True
            extra = {
                "label": label,
                "labelKind": label_kind,
                "heightM": round(height, 2),
                "heightSource": height_src,
                "heightEstimated": estimated,
                "osmType": "way",
                "osmId": int(way.get("id", "0")),
                "surveyed": "reconstructed",
            }
            if pbh:
                props = pbh.get("properties") or {}
                extra["pbh"] = {
                    "idEdif": props.get("ID_EDIF"),
                    "areaM2": props.get("AREA"),
                    "altEstModa": props.get("ALT_EST_MODAMDE_MINMDT"),
                    "altEstMax": props.get("ALT_EST_MAXMDE_MINMDT"),
                    "cotaMinMdt": props.get("COTA_MIN_MDT"),
                    "cotaMaxMde": props.get("COTA_MAX_MDE"),
                }
            buildings.append(
                feature_record(
                    fid=f"osm-way-{way.get('id')}",
                    kind="building",
                    geom_type="polygon",
                    rings_ll=[ring],
                    tags=tags,
                    source="osm",
                    extra=extra,
                )
            )

    for rel in osm.findall("relation"):
        tags = tags_of(rel)
        if "building" not in tags:
            continue
        outers = relation_outers(rel, ways, nodes)
        if not outers or not inside_campus_ll(outers[0]):
            continue
        label, label_kind = building_label(tags, "relation", rel.get("id", ""))
        height, height_src = parse_height(tags)
        lon, lat = ring_centroid(outers[0])
        pbh = match_pbh(lon, lat, pbh_buildings)
        pbh_h = pbh_height(pbh.get("properties") or {}) if pbh else None
        estimated = False
        if height is None and pbh_h is not None:
            height = pbh_h
            height_src = "pbh-alt-est"
            estimated = True
        if height is None:
            height = 8.0
            height_src = "default"
            estimated = True
        elif height_src == "osm-levels":
            estimated = True
        extra = {
            "label": label,
            "labelKind": label_kind,
            "heightM": round(height, 2),
            "heightSource": height_src,
            "heightEstimated": estimated,
            "osmType": "relation",
            "osmId": int(rel.get("id", "0")),
            "surveyed": "reconstructed",
            "holes": [project_ring(r) for r in relation_inners(rel, ways, nodes)],
        }
        if pbh:
            props = pbh.get("properties") or {}
            extra["pbh"] = {
                "idEdif": props.get("ID_EDIF"),
                "areaM2": props.get("AREA"),
                "altEstModa": props.get("ALT_EST_MODAMDE_MINMDT"),
                "altEstMax": props.get("ALT_EST_MAXMDE_MINMDT"),
            }
        buildings.append(
            feature_record(
                fid=f"osm-relation-{rel.get('id')}",
                kind="building",
                geom_type="polygon",
                rings_ll=outers,
                tags=tags,
                source="osm",
                extra=extra,
            )
        )

    # Areas and paths inside or crossing the campus.
    seen_area = set()
    for way in osm.findall("way"):
        tags = tags_of(way)
        ring = way_ring(way, nodes)
        kind = classify_area(tags)
        if kind and len(ring) >= 3 and inside_campus_ll(ring):
            fid = f"osm-way-{way.get('id')}"
            seen_area.add(way.get("id"))
            name = tags.get("name")
            areas.append(
                feature_record(
                    fid=fid,
                    kind=kind,
                    geom_type="polygon",
                    rings_ll=[ring],
                    tags=tags,
                    source="osm",
                    extra={
                        "label": name or "",
                        "surveyed": "reconstructed",
                    },
                )
            )
        if tags.get("highway") and len(ring) >= 2:
            if any(pip(p[0], p[1], campus_ring) for p in ring) or inside_campus_ll(ring):
                paths.append(
                    feature_record(
                        fid=f"osm-way-{way.get('id')}",
                        kind="path",
                        geom_type="line",
                        rings_ll=[ring],
                        tags=tags,
                        source="osm",
                        extra={"label": tags.get("name") or "", "highway": tags.get("highway")},
                    )
                )

    for rel in osm.findall("relation"):
        tags = tags_of(rel)
        kind = classify_area(tags)
        if not kind:
            continue
        outers = relation_outers(rel, ways, nodes)
        if not outers or not inside_campus_ll(outers[0]):
            continue
        areas.append(
            feature_record(
                fid=f"osm-relation-{rel.get('id')}",
                kind=kind,
                geom_type="polygon",
                rings_ll=outers,
                tags=tags,
                source="osm",
                extra={
                    "label": tags.get("name") or "",
                    "holes": [project_ring(r) for r in relation_inners(rel, ways, nodes)],
                    "surveyed": "reconstructed",
                },
            )
        )

    for node in osm.findall("node"):
        tags = tags_of(node)
        if tags.get("natural") != "tree":
            continue
        lon, lat = float(node.get("lon")), float(node.get("lat"))
        if not pip(lon, lat, campus_ring):
            continue
        e, n = lonlat_to_utm(lon, lat)
        trees.append(
            {
                "id": f"osm-node-{node.get('id')}",
                "kind": "tree",
                "x": round(e, 3),
                "y": round(n, 3),
                "tags": slim_tags(tags),
                "label": tags.get("name") or "",
                "source": "osm",
                "surveyed": "reconstructed",
            }
        )

    campus_utm = [lonlat_to_utm(lon, lat) for lon, lat in campus_ring]
    min_e = min(p[0] for p in campus_utm) - 40
    max_e = max(p[0] for p in campus_utm) + 40
    min_n = min(p[1] for p in campus_utm) - 40
    max_n = max(p[1] for p in campus_utm) + 40
    samples: list[tuple[float, float, float]] = []
    terrain_source = "pbh-curvas-1m"
    for feat in contours:
        props = feat.get("properties") or {}
        try:
            z = float(props.get("COTA_CURVA_NIVEL"))
        except (TypeError, ValueError):
            continue
        for line in geom_rings(feat.get("geometry") or {}):
            step = max(1, len(line) // 12)
            for lon, lat in line[::step]:
                e, n = lonlat_to_utm(lon, lat)
                if min_e - 80 <= e <= max_e + 80 and min_n - 80 <= n <= max_n + 80:
                    samples.append((e, n, z))
    if len(samples) >= 50:
        terrain = idw_grid(samples, min_e, min_n, max_e, max_n, cell=5.0)
    else:
        try:
            terrain = sample_anadem(min_e, min_n, max_e, max_n)
            terrain_source = "anadem"
        except Exception as err:  # noqa: BLE001
            print(f"  ANADEM unavailable: {err}", flush=True)
            terrain_source = "copernicus-glo30"
            terrain = sample_copernicus(min_e, min_n, max_e, max_n)
    flatten_pads(terrain, buildings, areas)

    named = sum(1 for b in buildings if b["labelKind"] == "name")
    ref_only = sum(1 for b in buildings if b["labelKind"] == "ref")
    unnamed = sum(1 for b in buildings if b["labelKind"] == "unnamed")
    counts = {
        "buildings": len(buildings),
        "buildingsNamed": named,
        "buildingsRefOnly": ref_only,
        "buildingsUnnamed": unnamed,
        "paths": len(paths),
        "trees": len(trees),
        "pitches": sum(1 for a in areas if a["kind"] == "pitch"),
        "pools": sum(1 for a in areas if a["kind"] == "pool"),
        "tracks": sum(1 for a in areas if a["kind"] == "track"),
        "parking": sum(1 for a in areas if a["kind"] == "parking"),
        "greens": sum(1 for a in areas if a["kind"] == "green"),
        "worship": sum(1 for a in areas if a["kind"] == "worship"),
        "pbhBuildingsBbox": len(pbh_buildings),
        "contourSegments": len(contours),
        "terrainSamples": len(samples) if samples else terrain["cols"] * terrain["rows"],
    }

    limitations = []
    if counts["trees"] == 0:
        limitations.append(
            "No individual trees are mapped as natural=tree inside the campus in this OSM extract, and the municipal tree inventory (SIIA-BH) is not published as an open download. Trees are omitted rather than invented."
        )
    if counts["pools"] == 0:
        limitations.append("No swimming pool polygon was found in the open data.")
    if counts["tracks"] == 0:
        limitations.append("No running-track polygon was found in the open data.")
    unnamed_pitch = [a["id"] for a in areas if a["kind"] == "pitch" and not a.get("label")]
    if unnamed_pitch:
        limitations.append(
            f"{len(unnamed_pitch)} pitch polygons have sport/surface tags but no name in OSM; they are shown by sport and surface only."
        )
    pool_unnamed = [a for a in areas if a["kind"] == "pool" and not a.get("label")]
    if pool_unnamed:
        limitations.append("The mapped swimming pool has leisure=swimming_pool and sport=swimming, but no name tag.")
    if not any("museu" in (b.get("label") or "").lower() or (b.get("tags") or {}).get("tourism") == "museum" for b in buildings):
        limitations.append("Museu de Ciências Naturais was not found as a named building in the extract.")
    limitations.append(
        "Building heights are mostly absent from OSM. Where PBH 2015 photogrammetric estimates exist they are used and flagged as estimated; otherwise a default height is used and flagged."
    )
    if terrain_source == "pbh-curvas-1m":
        limitations.append(
            "Terrain is interpolated from PBH 1 m contour lines, then flattened under building footprints, pitches, the pool and parking. The 2015 MDT raster is catalogued on the BHGeo cartographic collection without a direct open file URL in this pipeline."
        )
    elif terrain_source == "anadem":
        limitations.append(
            "PBH 1 m contours did not complete. Terrain is ANADEM, a 30 m bare-earth DTM, then flattened under building footprints, pitches, the pool and parking."
        )
    else:
        limitations.append(
            "PBH 1 m contour GetFeature stalled or was unreachable during this extract, and the 2015 MDT raster has no direct open download URL. Terrain is sampled from Copernicus GLO-30 (30 m DSM, which includes vegetation and building roofs) and flagged as reconstructed."
        )
        if contour_error:
            limitations.append(f"Contour WFS error recorded by the pipeline: {contour_error}")
    limitations.append(
        "Pitch line markings are drawn from the mapped outline and sport tag; they are a schematic reconstruction, not a surveyed marking plan."
    )
    limitations.append(
        "PBH EDIFICACAO supplies height estimates and identifiers. Building names come from OSM. PBH footprints were not substituted for OSM footprints."
    )

    bundle = {
        "id": "puc-minas",
        "crs": "EPSG:31983",
        "crsName": "SIRGAS 2000 / UTM zone 23S",
        "campus": {
            "osmWay": CAMPUS_WAY,
            "name": campus_tags.get("name"),
            "shortName": campus_tags.get("short_name"),
            "address": {
                "street": campus_tags.get("addr:street"),
                "housenumber": campus_tags.get("addr:housenumber"),
                "suburb": campus_tags.get("addr:suburb"),
                "city": campus_tags.get("addr:city"),
            },
            "ring": project_ring(campus_ring),
            "tags": slim_tags(campus_tags),
        },
        "terrain": terrain,
        "buildings": buildings,
        "areas": areas,
        "paths": paths,
        "trees": trees,
        "counts": counts,
        "limitations": limitations,
        "sources": [
            {
                "layer": "campus boundary, buildings, paths, pitches, pool, track, parking, greens, worship",
                "source": "OpenStreetMap",
                "via": "https://api.openstreetmap.org/api/0.6/map",
                "license": "ODbL 1.0",
                "attribution": "© OpenStreetMap contributors",
                "date": (osm_ts or fetched_at)[:10],
                "fetched": fetched_at,
                "surveyed": "reconstructed",
            },
            {
                "layer": "building height estimates and municipal building ids",
                "source": "Prefeitura de Belo Horizonte / Prodabel — EDIFICACAO (WFS BHMap)",
                "via": "https://bhmap.pbh.gov.br/v2/api/idebhgeo/wfs",
                "license": "Creative Commons Attribution (CC BY)",
                "attribution": "Prefeitura de Belo Horizonte, Prodabel",
                "date": "2015 survey; WFS extract " + fetched_at,
                "fetched": fetched_at,
                "surveyed": "estimated",
                "note": "ALT_EST_* heights are photogrammetric estimates from the 2015 MDE/MDT, not field-measured storey heights.",
            },
            terrain_source_record(terrain_source, fetched_at),
        ],
    }

    out_path = os.path.join(OUT_DIR, "campus.json")
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(bundle, fh, ensure_ascii=False, separators=(",", ":"))
    size = os.path.getsize(out_path)
    meta = {
        "file": "campus.json",
        "bytes": size,
        "counts": counts,
        "fetched": fetched_at,
        "limitations": limitations,
    }
    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(meta, fh, ensure_ascii=False, indent=2)
    print(json.dumps(meta, ensure_ascii=False, indent=2))
    if size > 15 * 1024 * 1024:
        print("WARNING: bundle exceeds 15 MB", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
