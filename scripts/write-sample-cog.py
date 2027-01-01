#!/usr/bin/env python3
"""Write small GeoTIFF/COG fixtures with embedded georeference and no world file."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import tifffile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "fixtures"


def geokeys(epsg: int) -> list[int]:
    return [
        1, 1, 0, 4,
        1024, 0, 1, 1,
        1025, 0, 1, 1,
        3072, 0, 1, epsg,
        3076, 0, 1, 9001,
    ]


def tags(origin_x: float, origin_y: float, scale: float, epsg: int, nodata: str | None) -> list:
    keys = geokeys(epsg)
    extra = [
        (33550, "d", 3, (scale, scale, 0.0), False),
        (33922, "d", 6, (0.0, 0.0, 0.0, origin_x, origin_y, 0.0), False),
        (34735, "H", len(keys), keys, False),
    ]
    if nodata is not None:
        extra.append((42113, "s", 0, nodata, False))
    return extra


def dem_grid(width: int, height: int) -> np.ndarray:
    z = np.zeros((height, width), np.float32)
    for r in range(height):
        for c in range(width):
            z[r, c] = 800 + 0.35 * c + 0.18 * r
            if (c - width / 2) ** 2 + (r - height / 2) ** 2 < (width / 5) ** 2:
                z[r, c] -= 5.5
    z[0, 0] = -9999
    return z


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    origin_x, origin_y, scale, epsg = 500000.0, 7800128.0, 2.0, 31983
    z = dem_grid(64, 64)
    extra = tags(origin_x, origin_y, scale, epsg, "-9999")

    tifffile.imwrite(
        OUT / "dem-sirgas-deflate.tif",
        z,
        photometric="minisblack",
        compression="deflate",
        tile=(32, 32),
        extratags=extra,
        metadata=None,
    )
    tifffile.imwrite(
        OUT / "dem-sirgas-lzw.tif",
        z,
        photometric="minisblack",
        compression="lzw",
        tile=(32, 32),
        extratags=extra,
        metadata=None,
    )

    cog = OUT / "dem-sirgas-cog.tif"
    with tifffile.TiffWriter(cog) as tw:
        tw.write(z, photometric="minisblack", compression="deflate", tile=(32, 32), extratags=extra, metadata=None)
        tw.write(
            z[::2, ::2],
            photometric="minisblack",
            compression="deflate",
            tile=(16, 16),
            subfiletype=1,
            metadata=None,
        )

    rgb = np.zeros((48, 48, 3), np.uint8)
    rgb[..., 0] = 168
    rgb[..., 1] = 92
    rgb[..., 2] = 48
    rgb[8:28, 10:36] = (28, 132, 78)
    rgb[30:44, 6:20] = (40, 70, 140)
    tifffile.imwrite(
        OUT / "rgb-sirgas-jpeg.tif",
        rgb,
        photometric="rgb",
        compression="jpeg",
        tile=(16, 16),
        extratags=tags(origin_x, origin_y, scale, epsg, None),
        metadata=None,
    )
    print("wrote GeoTIFF fixtures in", OUT)


if __name__ == "__main__":
    main()
