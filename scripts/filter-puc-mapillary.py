#!/usr/bin/env python3
"""Filter Mapillary image metadata to the PUC Minas campus and thin each sequence."""

from __future__ import annotations

import json
import math
import os
import sys
from collections import Counter
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

# Reuse the pipeline projection without running a fetch.
import importlib.util

spec = importlib.util.spec_from_file_location("fetch_puc", os.path.join(ROOT, "scripts", "fetch-puc-minas.py"))
fetch_puc = importlib.util.module_from_spec(spec)
assert spec.loader
spec.loader.exec_module(fetch_puc)

SOURCE = "/cursor/stores/bot/puc-mapillary/mapillary_images_bbox.json"
CAMPUS = os.path.join(ROOT, "public", "samples", "puc-minas", "campus.json")
OUT = os.path.join(ROOT, "public", "samples", "puc-minas", "mapillary.json")
BUFFER_M = 20.0
SPACING_M = 8.0


def dist_to_ring(e: float, n: float, ring: list[list[float]]) -> float:
    best = float("inf")
    for i in range(len(ring)):
        x1, y1 = ring[i - 1]
        x2, y2 = ring[i]
        dx, dy = x2 - x1, y2 - y1
        length2 = dx * dx + dy * dy or 1e-9
        t = max(0.0, min(1.0, ((e - x1) * dx + (n - y1) * dy) / length2))
        best = min(best, math.hypot(e - (x1 + t * dx), n - (y1 + t * dy)))
    return best


def main() -> None:
    campus = json.load(open(CAMPUS, encoding="utf-8"))
    ring = campus["campus"]["ring"]
    images = json.load(open(SOURCE, encoding="utf-8"))
    inside = []
    buffered = []
    for image in images:
        lon, lat = image["geometry"]["coordinates"]
        e, n = fetch_puc.lonlat_to_utm(lon, lat)
        in_campus = fetch_puc.utm_pip(e, n, ring)
        near = in_campus or dist_to_ring(e, n, ring) <= BUFFER_M
        if in_campus:
            inside.append(image)
        if near:
            buffered.append((image, e, n, in_campus))

    by_seq: dict[str, list] = {}
    for image, e, n, in_campus in buffered:
        by_seq.setdefault(image.get("sequence") or image["id"], []).append((image, e, n, in_campus))

    kept = []
    for seq, rows in by_seq.items():
        rows.sort(key=lambda row: row[0].get("captured_at") or 0)
        last = None
        for image, e, n, in_campus in rows:
            if last and math.hypot(e - last[0], n - last[1]) < SPACING_M:
                continue
            kept.append(
                {
                    "id": str(image["id"]),
                    "lon": round(image["geometry"]["coordinates"][0], 7),
                    "lat": round(image["geometry"]["coordinates"][1], 7),
                    "captured_at": image.get("captured_at"),
                    "compass_angle": None if image.get("compass_angle") is None else round(float(image["compass_angle"]), 2),
                    "creator": (image.get("creator") or {}).get("username") or "",
                    "sequence": image.get("sequence") or "",
                }
            )
            last = (e, n)

    kept.sort(key=lambda row: (row["sequence"], row["captured_at"] or 0))
    dates = [row["captured_at"] for row in kept if row["captured_at"]]
    creators = Counter(row["creator"] or "(sem nome)" for row in kept)
    inside_ids = {str(image["id"]) for image in inside}
    inside_kept = sum(1 for row in kept if row["id"] in inside_ids)
    payload = {
        "source": "Mapillary",
        "license": "CC BY-SA 4.0",
        "attribution": "Imagem © Mapillary / contribuidores, CC BY-SA 4.0",
        "filter": {
            "input": len(images),
            "insideCampus": len(inside),
            "insideOrBuffer20m": len(buffered),
            "kept": len(kept),
            "keptInside": inside_kept,
            "spacingM": SPACING_M,
            "bufferM": BUFFER_M,
        },
        "creators": dict(creators.most_common()),
        "dateMin": datetime.fromtimestamp(min(dates) / 1000, timezone.utc).date().isoformat() if dates else None,
        "dateMax": datetime.fromtimestamp(max(dates) / 1000, timezone.utc).date().isoformat() if dates else None,
        "images": kept,
    }
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    print(json.dumps({k: payload[k] for k in ("filter", "creators", "dateMin", "dateMax")}, ensure_ascii=False, indent=2))
    print("bytes", os.path.getsize(OUT))


if __name__ == "__main__":
    main()
