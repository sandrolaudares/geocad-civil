#!/usr/bin/env python3
"""Write a small LAS 1.2 sample of the nested-basin terrain."""
import math
import struct
from pathlib import Path

X0 = 612400.0
Y0 = 7798600.0


def basin_z(x, y):
    cx = X0 + 160
    cy = Y0 + 128
    z = 88 - 0.006 * (x - X0) + 0.003 * (y - Y0)
    r = math.hypot(x - cx, y - cy)
    if r < 92:
        z -= 2.6 * (1 - r / 92) ** 1.15
    p1 = math.hypot(x - (cx - 32), y - cy)
    p2 = math.hypot(x - (cx + 34), y - (cy + 8))
    if p1 < 22:
        z -= 1.55 * (1 - p1 / 22)
    if p2 < 20:
        z -= 1.35 * (1 - p2 / 20)
    if X0 + 248 < x < X0 + 270:
        z += 1.7
    return z


def main():
    points = []
    for i in range(28):
        for j in range(22):
            x = X0 + 20 + i * 10
            y = Y0 + 16 + j * 10
            points.append((x, y, basin_z(x, y)))
    scale = 0.001
    offset_x, offset_y, offset_z = X0, Y0, 0.0
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    zs = [p[2] for p in points]
    header = bytearray(227)
    header[0:4] = b"LASF"
    header[24] = 1
    header[25] = 2
    struct.pack_into("<H", header, 94, 227)
    struct.pack_into("<I", header, 96, 227)
    header[104] = 0
    struct.pack_into("<H", header, 105, 20)
    struct.pack_into("<I", header, 107, len(points))
    struct.pack_into("<I", header, 111, len(points))
    struct.pack_into("<ddd", header, 131, scale, scale, scale)
    struct.pack_into("<ddd", header, 155, offset_x, offset_y, offset_z)
    struct.pack_into("<dddddd", header, 179, max(xs), min(xs), max(ys), min(ys), max(zs), min(zs))
    body = bytearray()
    for x, y, z in points:
        body += struct.pack(
            "<iiiHBBbBH",
            int(round((x - offset_x) / scale)),
            int(round((y - offset_y) / scale)),
            int(round((z - offset_z) / scale)),
            1,
            0b00001001,
            2,
            0,
            0,
            0,
        )
    out = Path(__file__).resolve().parents[1] / "public" / "amostra-bacias.las"
    out.write_bytes(header + body)
    print(f"wrote {out} ({len(points)} points)")


if __name__ == "__main__":
    main()
