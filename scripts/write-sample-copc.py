#!/usr/bin/env python3
"""Write a tiny COPC (LAS 1.4 + COPC info/hierarchy + LAZ chunks) for tests.

The cloud sits in SIRGAS 2000 / UTM 23S with a WKT VLR, mixed classes
(including ground class 2) and two octree levels so LOD can be exercised.
"""

from __future__ import annotations

import io
import struct
from pathlib import Path

import lazrs
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "fixtures" / "sample-sirgas.copc.laz"

WKT = (
    'PROJCS["SIRGAS 2000 / UTM zone 23S",'
    'GEOGCS["SIRGAS 2000",DATUM["Sistema_de_Referencia_Geocentrico_para_las_AmericaS_2000",'
    'SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],'
    'UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],'
    'PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-45],'
    'PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],'
    'PARAMETER["false_northing",10000000],UNIT["metre",1],AUTHORITY["EPSG","31983"]]'
)

SCALE = (0.001, 0.001, 0.001)
OFFSET = (500000.0, 7800000.0, 0.0)


def pack_points(rows: list[tuple[float, float, float, int]]) -> bytes:
    out = bytearray()
    for x, y, z, cls in rows:
        xi = int(round((x - OFFSET[0]) / SCALE[0]))
        yi = int(round((y - OFFSET[1]) / SCALE[1]))
        zi = int(round((z - OFFSET[2]) / SCALE[2]))
        out += struct.pack("<iiiHBBBBhHd", xi, yi, zi, 20, 0x09, 0, cls, 0, 0, 1, 0.0)
    return bytes(out)


def compress_chunk(raw: bytes) -> bytes:
    vlr = lazrs.LazVlr.new_for_compression(6, 0, True)
    dest = io.BytesIO()
    compressor = lazrs.LasZipCompressor(dest, vlr)
    compressor.compress_many(raw)
    compressor.done()
    blob = dest.getvalue()
    table = struct.unpack_from("<Q", blob, 0)[0]
    return blob[8:table]


def vlr(user: str, record: int, payload: bytes, desc: str) -> bytes:
    user_b = user.encode("ascii")[:16].ljust(16, b"\x00")
    desc_b = desc.encode("ascii")[:32].ljust(32, b"\x00")
    return struct.pack("<H16sHH", 0, user_b, record, len(payload)) + desc_b + payload


def evlr(user: str, record: int, payload: bytes, desc: str) -> bytes:
    user_b = user.encode("ascii")[:16].ljust(16, b"\x00")
    desc_b = desc.encode("ascii")[:32].ljust(32, b"\x00")
    return struct.pack("<H16sHQ", 0, user_b, record, len(payload)) + desc_b + payload


def laszip_vlr() -> bytes:
    rec = lazrs.LazVlr.new_for_compression(6, 0, True).record_data()
    return vlr("laszip encoded", 22204, rec, "laz-perf variant")


def main() -> None:
    rng = np.random.default_rng(23)
    xs = 500020 + rng.random(180) * 80
    ys = 7800020 + rng.random(180) * 80
    zs = 810 + 0.08 * (xs - 500020) + 0.05 * (ys - 7800020)
    # Nested depression so hydrology has something to find.
    dist = np.hypot(xs - 500060, ys - 7800060)
    zs = np.where(dist < 18, zs - 4.5, zs)
    classes = np.where(rng.random(180) < 0.7, 2, 1).astype(int)

    rows = list(zip(xs.tolist(), ys.tolist(), zs.tolist(), classes.tolist()))
    minx, maxx = min(xs), max(xs)
    miny, maxy = min(ys), max(ys)
    minz, maxz = min(zs), max(zs)
    cx = (minx + maxx) / 2
    cy = (miny + maxy) / 2
    cz = (minz + maxz) / 2
    half = max(maxx - cx, maxy - cy, maxz - cz, 1.0) * 1.01

    # Root keeps a sparse sample; children keep the rest, split by quadrant.
    root_rows = rows[::6]
    rest = [p for i, p in enumerate(rows) if i % 6]
    children: dict[tuple[int, int, int, int], list] = {
        (1, 0, 0, 0): [],
        (1, 1, 0, 0): [],
        (1, 0, 1, 0): [],
        (1, 1, 1, 0): [],
    }
    for p in rest:
        ix = 0 if p[0] < cx else 1
        iy = 0 if p[1] < cy else 1
        children[(1, ix, iy, 0)].append(p)

    nodes = [((0, 0, 0, 0), root_rows)] + [(k, v) for k, v in children.items() if v]

    wkt_payload = WKT.encode("utf-8") + b"\x00"
    laz_vlr = laszip_vlr()
    info_placeholder = vlr("copc", 1, b"\x00" * 160, "COPC info")
    wkt_vlr = vlr("LASF_Projection", 2112, wkt_payload, "WKT")
    vlrs = info_placeholder + laz_vlr + wkt_vlr
    header_size = 375
    point_offset = header_size + len(vlrs)

    chunks: list[tuple[tuple[int, int, int, int], bytes, int]] = []
    for key, pts in nodes:
        raw = pack_points(pts)
        chunks.append((key, compress_chunk(raw), len(pts)))

    # Point data: 8-byte chunk-table offset, then chunks, then a trivial table.
    cursor = point_offset + 8
    entries = []
    body = bytearray()
    for key, chunk, count in chunks:
        entries.append((key, cursor, len(chunk), count))
        body += chunk
        cursor += len(chunk)
    chunk_table_offset = cursor
    # Uncompressed chunk table: version 0, count, then (point_count, byte_size) per chunk? 
    # LASzip stores a compressed table. COPC readers use the hierarchy, so a
    # minimal table is enough for sequential fallbacks that only need the offset.
    table = struct.pack("<II", 0, len(chunks))
    for _, _, size, count in entries:
        table += struct.pack("<II", count, size)

    point_data = struct.pack("<Q", chunk_table_offset) + body + table
    evlr_offset = point_offset + len(point_data)

    hier = bytearray()
    for key, offset, size, count in entries:
        hier += struct.pack("<iiiiQii", key[0], key[1], key[2], key[3], offset, size, count)
    hierarchy = evlr("copc", 1000, bytes(hier), "COPC hierarchy")

    spacing = (half * 2) / 8.0
    info = struct.pack(
        "<dddddQQ dd",
        cx,
        cy,
        cz,
        half,
        spacing,
        evlr_offset + 60,
        len(hier),
        0.0,
        0.0,
    ) + b"\x00" * (160 - 72)
    info_vlr = vlr("copc", 1, info, "COPC info")
    vlrs = info_vlr + laz_vlr + wkt_vlr
    if header_size + len(vlrs) != point_offset:
        raise SystemExit("VLR size changed after info rewrite")

    header = bytearray(375)
    header[0:4] = b"LASF"
    struct.pack_into("<H", header, 6, 1 << 4)  # WKT
    header[24] = 1
    header[25] = 4
    header[26:58] = b"GeoCAD Civil fixture".ljust(32, b"\x00")
    header[58:90] = b"write-sample-copc".ljust(32, b"\x00")
    struct.pack_into("<HH", header, 90, 1, 2026)
    struct.pack_into("<H", header, 94, 375)
    struct.pack_into("<I", header, 96, point_offset)
    struct.pack_into("<I", header, 100, 3)
    header[104] = 6 | 0x80
    struct.pack_into("<H", header, 105, 30)
    struct.pack_into("<ddd", header, 131, *SCALE)
    struct.pack_into("<ddd", header, 155, *OFFSET)
    struct.pack_into("<dddddd", header, 179, maxx, minx, maxy, miny, maxz, minz)
    struct.pack_into("<Q", header, 235, evlr_offset)
    struct.pack_into("<I", header, 243, 1)
    struct.pack_into("<Q", header, 247, len(rows))

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(bytes(header) + vlrs + point_data + hierarchy)
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes, {len(rows)} points, {len(entries)} nodes)")


if __name__ == "__main__":
    main()
