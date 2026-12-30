# GeoCAD Civil

GeoCAD Civil é uma ferramenta web de código aberto para desenho CAD e engenharia civil, integrada ao QGIS. O aplicativo roda no navegador, em português, sem instalação.

Aplicativo publicado: [https://geografia.lat/geocad/](https://geografia.lat/geocad/)

O núcleo de geometria e de terraplenagem é escrito em Rust e compilado para WebAssembly. Os contratos formais, inspirados em Rattle, ficam em `rattle-core/` e são conferidos em tempo de execução a cada cálculo. Se o módulo WebAssembly não iniciar, um motor TypeScript de reserva assume o cálculo.

## Recursos

### Fase 1 — CAD 2D, topografia e prancha

- CAD 2D: linha, polilinha, polígono, retângulo, círculo, ponto com cota, medida, OSNAP e Ortho.
- Edição: TRIM, EXTEND, OFFSET, FILLET, CHAMFER, MIRROR, ROTATE, SCALE, MOVE, COPY e hachuras.
- Blocos de topografia, referências externas (XREF) e cotagem técnica.
- Prancha ABNT com carimbo, escala e exportação em PDF vetorial.
- Topografia: importação de pontos XYZ e CSV, malha TIN por triangulação de Delaunay e consulta de cota no terreno.
- Curvas de nível, com intervalo configurável, curvas mestras e intermediárias.
- Alinhamento e perfil longitudinal, com estaqueamento e greide de projeto.
- Volumes de corte e aterro.
- Visão 3D do terreno, com órbita, zoom e exagero vertical.
- Importação de GeoJSON, DXF, CSV e DWG. Exportação de GeoJSON, DXF, DWG, PDF da prancha e pacote para QGIS.
- A leitura e a gravação de DWG usam a biblioteca MIT `acad-ts`, no próprio navegador. O DXF de intercâmbio com AutoCAD e Civil 3D também sai em R2010/R2018.

### Fase 2 — Projeto viário

- Alinhamento por PIs, curvas circulares e clotoides, estaqueamento DNIT.
- Greide com curvas verticais parabólicas, seção-tipo, superelevação e corredor 3D.
- Seções transversais, notas de serviço e diagrama de Bruckner.

### Fase 4 — Hidrologia de depressões

- Delineação de depressões aninhadas e hierarquia de bacias (merge trees) sobre a TIN, um MDT raster ou uma nuvem LAS/LAZ.
- Simulação fill-and-spill para um volume de chuva, com tempo de enchimento e caminhos de extravasamento no mapa e na visão 3D.
- Roteamento Fill-Spill-Merge entre depressões e o exutório.
- Condicionamento hidrológico: preenchimento de depressões, breach e queima de bueiros nos cruzamentos da rede de drenagem.
- Empoçamento após a terraplenagem do platô.
- Importação de LAS/LAZ (COPC quando o arquivo puder ser lido como LAZ) e de MDT ASCII ESRI.

Os algoritmos seguem a abordagem do projeto aberto lidar-rs, de Qiusheng Wu (<https://github.com/opengeos/lidar-rs>, crate `lidar` em <https://crates.io/crates/lidar>, documentação em <https://lidar-rs.opengeos.org>), e o artigo Wu, Lane, Prenger e Zhang, *Open-source, high-performance nested depression delineation and fill-and-spill inundation simulation* (EarthArXiv, DOI 10.31223/X5PN9K). O código-fonte do lidar-rs é MIT; o binário publicado incorpora richdem sob GPL-3.0, então o GeoCAD Civil reimplementa os algoritmos no próprio motor MIT e credita o projeto e o artigo. A leitura LAS/LAZ usa os crates `las` (MIT) e `laz` (Apache-2.0). Os avisos de terceiros estão em [NOTICE](NOTICE).

### Fase 3 — Platôs, taludes e redes

- Platôs a partir de polígono fechado, com cota de projeto ou equilíbrio automático corte=aterro.
- Taludes independentes de corte e aterro, banquetas com altura, largura e declividade de drenagem.
- Encontro do talude com a TIN (saia de aterro e crista de corte), hachuras de talude na planta, malha 3D e volumes de corte, aterro, saldo, área e altura máxima.
- Redes de drenagem pluvial e esgoto sanitário: PV, BL e caixa, tubulações de DN 150 a DN 1500, Manning, tensão trativa, recobrimento, perfil longitudinal e quantitativos de vala.
- Exportação dos quantitativos em CSV e do platô e da rede em GeoJSON e DXF, com notas na prancha ABNT.

Cinco projetos de exemplo acompanham o aplicativo: Loteamento Serra Verde, Trecho Rodoviário MG-010, Rodovia Vicinal — Estrada do Parque (600 m), Loteamento Completo — Platô Industrial + Rede de Drenagem e Bacias Aninhadas — Depressões e Fill-Spill.

## Desenvolvimento local

É preciso ter Node.js 20 ou superior, Rust estável, o alvo `wasm32-unknown-unknown` e o `wasm-pack`.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
npm install
npm run dev
```

`npm run dev` e `npm run build` recompilam o motor Rust com `wasm-pack` e em seguida iniciam o Vite.

Para testar o motor e gerar o pacote de produção:

```sh
npm test
npm run build
npm run preview
```

O build fica em `dist/` e usa caminhos relativos. O mesmo pacote funciona na raiz do site e em um subcaminho, desde que a URL termine com barra, como em `https://geografia.lat/geocad/`.

## Licença

Copyright (c) 2026 Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas.

Este projeto é distribuído sob a licença MIT. O texto completo está no arquivo [LICENSE](LICENSE).

---

## English overview

GeoCAD Civil is an open-source web CAD and civil engineering tool integrated with QGIS. It runs entirely in the browser. Geometry and earthwork calculations come from a Rust engine compiled to WebAssembly, with formal contracts inspired by Rattle.

Main features: 2D CAD editing, hatches, blocks, external references, technical dimensions, ABNT plot sheets, Delaunay TIN, contours, longitudinal profile, road alignments with circular curves and clothoids, graded pads with benches and daylight, drainage and sewer networks with Manning checks, nested depression hydrology with fill-and-spill, cut and fill earthwork, a 3D terrain viewer, and import and export of QGIS, GeoJSON, DXF, DWG, CSV, LAS and LAZ.

Hydrology follows the published approach of Qiusheng Wu's lidar-rs project and the EarthArXiv paper by Wu, Lane, Prenger and Zhang (DOI 10.31223/X5PN9K). The algorithms were reimplemented in this MIT engine; see NOTICE.

Live app: [https://geografia.lat/geocad/](https://geografia.lat/geocad/)

Copyright (c) 2026 Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas. License: MIT. See [LICENSE](LICENSE).
