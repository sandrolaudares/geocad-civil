# GeoCAD Civil

Author and coordinator: Sandro Laudares. Contact: [Laudares@pucminas.br](mailto:Laudares@pucminas.br). Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas. Source: [https://github.com/sandrolaudares/geocad-civil](https://github.com/sandrolaudares/geocad-civil).

GeoCAD Civil is an open-source web tool for CAD drawing and civil engineering, integrated with QGIS. Version 2.4.0 opens the PUC Minas Coração Eucarístico campus as a navigable 3D digital twin, with named buildings, sports areas, the pool, the museum and terrain. It runs in the browser with no installation. The interface is available in Brazilian Portuguese and English. Use the PT | EN switcher in the header. A non-Portuguese browser opens in English, the choice is stored, and `?lang=en` opens the English interface. On phones and tablets the map takes most of the screen: header actions collapse into a menu, workflow steps scroll horizontally, CAD tools sit on a bottom bar with large touch targets, and layers plus tab panels open as sheets. On the 2D canvas a tap places a point, pinch zooms, Pan mode drags with one finger, and Finish (or a long press) ends a polyline. In the 3D view one finger orbits and pinch zooms.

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
- Import of GeoJSON, DXF, CSV and DWG. Export of GeoJSON, DXF, DWG, sheet PDF and a QGIS package.
- Import of COG and GeoTIFF from a local file or an HTTPS URL with range requests. Georeference and CRS come from the file tags; a world file (.tfw/.wld) is only a fallback. Elevation rasters become terrain; RGB imagery becomes a georeferenced plan underlay. Common compressions: Deflate, LZW and JPEG.
- Import of COPC (LAS 1.4 with COPC VLR and hierarchy) from a local file or an HTTPS URL, reading only the octree nodes and levels needed. CRS comes from WKT or GeoKeys. Ground class 2, when present, feeds the terrain.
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
- Import of LAS/LAZ, COPC with octree and LOD reads, elevation COG/GeoTIFF and ESRI ASCII DEM.

The algorithms follow the approach of Qiusheng Wu's open lidar-rs project (<https://github.com/opengeos/lidar-rs>, crate `lidar` at <https://crates.io/crates/lidar>, documentation at <https://lidar-rs.opengeos.org>) and the paper by Wu, Lane, Prenger and Zhang, *Open-source, high-performance nested depression delineation and fill-and-spill inundation simulation* (EarthArXiv, DOI 10.31223/X5PN9K). The lidar-rs source is MIT; the published binary links richdem under GPL-3.0, so GeoCAD Civil reimplements the algorithms in its own MIT engine and credits the project and the paper. LAS/LAZ reading uses the `las` crate (MIT) and the `laz` crate (Apache-2.0). COG/GeoTIFF uses `geotiff.js` (MIT), COPC uses `copc` (MIT) and `laz-perf` (Apache-2.0), and reprojection uses `proj4js` (MIT). Third-party notices are in [NOTICE](NOTICE).

Public CORS-enabled samples with range requests and no world file:
- KyFromAbove DEM COG: `https://kyfromabove.s3.us-west-2.amazonaws.com/elevation/DEM/Phase2/N160E220_2023_DEM_Phase2_cog.tif`
- KyFromAbove COPC: `https://kyfromabove.s3.us-west-2.amazonaws.com/elevation/PointCloud/Phase2/N160E220_LAS_Phase2.copc.laz`

### Open channels and catchment hydrology

- Catchment delineation from an outlet on the TIN or DEM, or from a drawn or imported polygon. Area, main flow-path length, mean slope and elevation drop.
- Time of concentration by Kirpich, California Culverts Practice / Chow and Giandotti.
- Design rainfall from the IDF equation `i = K·T^a/(t+b)^c`, with return period and editable coefficients. The presets are examples; the engineer must use the local IDF.
- Peak flow with automatic method choice: Rational for small catchments (default threshold 2 km², configurable), Modified Rational and SCS-CN / TR-55 unit hydrograph for larger ones. C and CN weighted by an editable land-use table.
- Channel alignment and grade, with trapezoidal, rectangular, triangular, open-circular and compound sections. Manning normal and critical depth, Froude, velocity, freeboard, shear stress and permissible velocity by lining. Width or depth sized for the design discharge.
- Sections with water level, cut and fill against the terrain, and excavation volume along the channel.
- PDF report, section CSV, DXF/DWG of the channel and GeoJSON of the catchment and channel.

### BIM and digital twin

- **BIM / Digital twin** tab: IFC2x3 and IFC4 STEP (`.ifc`) import in the Rust/WASM engine, with the spatial tree Site > Building > Storey > Elements, properties and Psets.
- Georeferencing from `IfcMapConversion` and `IfcProjectedCRS`. Without a map conversion, the user places, rotates and scales the model with a reference point and a SIRGAS 2000 / UTM CRS.
- 3D scene combining the BIM model with TIN/DEM, COPC cloud, corridor, pipe network and channel. Picking, inspector, class filter, isolate, hide, section plane and measurement.
- Civil export to IFC4 (`IfcAlignment`, `IfcRoad`, `IfcPipeSegment`, `IfcGeographicElement` or `IfcBuildingElementProxy`), glTF/3D Tiles, GeoJSON and CSV.
- Digital twin: water level, flow, rainfall and settlement sensors from CSV/JSON or an HTTP URL, thresholds, alerts, a timeline and a per-asset dashboard. Channel water level is compared with freeboard; pipe flow with Manning capacity.
- QGIS interoperability: GeoPackage and GeoJSON with properties, to open beside the existing GeoCAD QGIS package.
- IFC reading, tessellation, unit conversion and thresholds live in `rust-engine/`, with contracts in `rattle-core/bim.rattle`. Large files are tessellated in batches, with LOD and, above 1.5 MB, in a Web Worker.

The **Digital twin — drainage and sample building** project places an open IFC operations building, generated by GeoCAD itself, on the channel catchment terrain, with a simulated sensor series and a level alert.

The **PUC Minas — Coração Eucarístico campus** sample opens with `?sample=puc-minas`. The static bundle in `public/samples/puc-minas/` is fetched only when that sample opens. The scene uses SIRGAS 2000 / UTM zone 23S (EPSG:31983), with orbit, top view, 1.7 m walking, cycling on paths, a mini-map, and a VR button when the browser supports WebXR. Every campus building is clickable and carries a floating name. The name comes from OpenStreetMap; if the data has no name, the label says the building is unnamed and cites the OSM id. The side list searches buildings and flies the camera to the selected one.

Campus sources, all open:
- Boundary, buildings, paths, pitches, courts, track, pool, parking, plazas and green areas: OpenStreetMap, ODbL, © OpenStreetMap contributors. Extracted on 2 Jan 2027; the newest node in the extract is dated 6 Nov 2026.
- Estimated building height and municipal building id: Prodabel / City of Belo Horizonte, EDIFICACAO layer, CC BY, 2015 photogrammetric survey. The PBH height is a photogrammetric estimate and is flagged as estimated. If neither OSM nor PBH has a height, a default of 8 m is used and also flagged.
- Terrain: Copernicus DEM GLO-30, a 30 m surface model, with Copernicus attribution. PBH 1 m contours (CC BY) were queried, but WFS GetFeature timed out during this extract. The 2015 MDT is catalogued without a direct open file URL.
- Individual trees: no `natural=tree` node falls inside the campus in this extract, and the municipal SIIA-BH inventory is not published as an open download. No trees were invented.

To repeat the extract: `python3 scripts/fetch-puc-minas.py`.

Eight sample projects ship with the app, plus the fictitious farm: Serra Verde Subdivision, MG-010 Highway Segment, Local Road — Park Road (600 m), Complete Subdivision — Industrial Pad + Drainage Network, Nested Basins — Depressions and Fill-Spill, Drainage channel — sample catchment, Digital twin — drainage and sample building, and PUC Minas — Coração Eucarístico campus.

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

### GeoCAD Topo — rural property georeferencing

- Point import from XYZ/CSV, Leica GSI, IDX/IDEX, SQLite DBX, HeXML, Topcon, South, Trimble JobXML, DC 10.70 and .job. Classic Leica DBX (XCF/X01) has no public specification. Trimble does not publish the .job format; the reader follows the open OpenFieldView notes.
- Open, closed and linked traverses, with angular and linear closure, Bowditch, transit and least-squares adjustment, radiation and trigonometric leveling.
- RINEX 2.11/3.x reading, static double-difference baseline with an integer-fix attempt and ratio test, and IBGE-PPP import. The 7 Dec 2026 MGBH–MGJP check stayed float, 0.53 m from the official SIRGAS baseline vector.
- SIGEF register: vertex code, M/P/V type, method, sigmas, limits, neighbours and property data.
- Area and perimeter in the Local Geodetic System, compared with UTM and LTM.
- SIGEF ODS spreadsheet, validation, memorial, consent letters, monument record, report and INCRA plan.
- Parcel division and merger, and conversions among SAD 69, Córrego Alegre, SIRGAS 2000, UTM, LTM, RTM and SGL, including IBGE NTv2 grids.
- QGIS package with a GeoPackage and `layer_styles`, INCRA plan as PDF, DXF and DWG, and shapefile, KML and CAR import/export.

The Boa Vista sample is a fictitious property, for demonstration only.

## License

Copyright (c) 2026 Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas.

This project is distributed under the MIT license. The full text is in [LICENSE](LICENSE).
