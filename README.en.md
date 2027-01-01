# GeoCAD Civil

GeoCAD Civil is an open-source web tool for CAD drawing and civil engineering, integrated with QGIS. It runs in the browser with no installation. The interface is available in Brazilian Portuguese (default) and English. Use the PT | EN switcher in the header. The choice is stored in the browser, and `?lang=en` opens the English interface.

Portuguese documentation: [README.md](README.md).

Published app: [https://geografia.lat/geocad/](https://geografia.lat/geocad/)

Geometry and earthwork calculations are written in Rust and compiled to WebAssembly. Formal contracts, inspired by Rattle, live in `rattle-core/` and are checked at runtime on every calculation. If the WebAssembly module fails to start, a TypeScript fallback engine takes over.

## Features

### Phase 1 — 2D CAD, topography and sheet

- 2D CAD: line, polyline, polygon, rectangle, circle, point with elevation, measure, OSNAP and Ortho.
- Editing: TRIM, EXTEND, OFFSET, FILLET, CHAMFER, MIRROR, ROTATE, SCALE, MOVE, COPY and hatches.
- Survey blocks, external references (XREF) and technical dimensions.
- ABNT sheet with title block, scale and vector PDF export.
- Topography: XYZ and CSV point import, Delaunay TIN mesh and terrain elevation query.
- Contour lines with a configurable interval, index contours and intermediate contours.
- Alignment and longitudinal profile, with stations and design grade.
- Cut and fill volumes.
- 3D terrain view with orbit, zoom and vertical exaggeration.
- Import of GeoJSON, DXF, CSV, DWG, GeoTIFF/COG and COPC, from a local file or an HTTPS URL. Export of GeoJSON, DXF, DWG, sheet PDF and a QGIS package.
- DWG reading and writing use the MIT `acad-ts` library in the browser. Exchange DXF for AutoCAD and Civil 3D is also written as R2010/R2018.

### Phase 2 — Road design

- Alignment by PIs, circular curves and clothoids, DNIT stationing.
- Grade with parabolic vertical curves, typical section, superelevation and 3D corridor.
- Cross sections, construction notes and mass-haul diagram.

### Phase 3 — Pads, slopes and networks

- Pads from a closed polygon, with a design elevation or automatic cut = fill balance.
- Independent cut and fill slopes, benches with height, width and drainage slope.
- Slope intersection with the TIN (fill toe and cut crest), slope hatches on the plan, 3D mesh, and cut, fill, net, area and maximum height.
- Storm drainage and sanitary sewer networks: manholes, catch basins and inlets, pipes from DN 150 to DN 1500, Manning, tractive stress, cover, longitudinal profile and trench quantities.
- Quantity export as CSV, and pad and network export as GeoJSON and DXF, with notes on the ABNT sheet.

### Phase 4 — Depression hydrology

- Nested depression delineation and basin hierarchy (merge trees) on the TIN, a raster DEM or a LAS/LAZ cloud.
- Fill-and-spill simulation for a rainfall volume, with fill time and spill paths on the map and in the 3D view.
- Fill-Spill-Merge routing between depressions and the outlet.
- Hydro-conditioning: depression filling, breaching, and culvert burning at drainage crossings.
- Ponding after pad grading.
- Import of LAS/LAZ, COPC (hierarchy and LOD) and ESRI ASCII DEM.
- GeoTIFF and Cloud Optimized GeoTIFF: an elevation DEM becomes terrain, TIN, contours and hydrology; RGB imagery becomes a georeferenced plan underlay. Placement comes from the file tags (ModelTiepoint, ModelPixelScale, ModelTransformation and GeoKeys), with no world file. A URL uses HTTP Range requests and picks a suitable overview. Compressions read: uncompressed, Deflate, LZW and JPEG.
- Local or remote COPC: reads the COPC VLR and hierarchy, loads nodes up to a point budget, and uses ground class 2 when it is present. The CRS comes from WKT or GeoKeys.

The algorithms follow the approach of Qiusheng Wu's open lidar-rs project (<https://github.com/opengeos/lidar-rs>, crate `lidar` at <https://crates.io/crates/lidar>, documentation at <https://lidar-rs.opengeos.org>) and the paper by Wu, Lane, Prenger and Zhang, *Open-source, high-performance nested depression delineation and fill-and-spill inundation simulation* (EarthArXiv, DOI 10.31223/X5PN9K). The lidar-rs source is MIT; the published binary links richdem under GPL-3.0, so GeoCAD Civil reimplements the algorithms in its own MIT engine and credits the project and the paper. LAS/LAZ reading uses the `las` crate (MIT) and the `laz` crate (Apache-2.0). Third-party notices are in [NOTICE](NOTICE).

Five sample projects ship with the app: Serra Verde Subdivision, MG-010 Highway Segment, Local Road — Park Road (600 m), Complete Subdivision — Industrial Pad + Drainage Network, and Nested Basins — Depressions and Fill-Spill.

## Local development

You need Node.js 20 or later, stable Rust, the `wasm32-unknown-unknown` target and `wasm-pack`.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
npm install
npm run dev
```

`npm run dev` and `npm run build` rebuild the Rust engine with `wasm-pack` and then start Vite.

To test the engine and produce the release package:

```sh
npm test
npm run build
npm run preview
```

The build lands in `dist/` and uses relative paths. The same package works at the site root and under a subpath, as long as the URL ends with a slash, as in `https://geografia.lat/geocad/`.

Public samples with CORS and HTTP Range, for checking remote reads:

- RGB COG: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/23/K/MP/2026/9/S2C_23KMP_20260909_0_L2A/TCI.tif`
- Elevation COG: `https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n38w123/USGS_13_n38w123.tif`
- COPC: `https://s3.amazonaws.com/hobu-lidar/autzen-classified.copc.laz`

Local test files live in `tests/fixtures/` and do not need a world file.

## License

Copyright (c) 2026 Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas.

This project is distributed under the MIT license. The full text is in [LICENSE](LICENSE).
