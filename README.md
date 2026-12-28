# GeoCAD Civil

CAD 2D e ferramentas de Civil 3D no navegador, com exportação para QGIS e AutoCAD.

O aplicativo abre direto na web, em português, sem instalação. O núcleo de geometria e terraplenagem roda em Rust compilado para WebAssembly. Se o WASM não iniciar, um motor TypeScript de reserva assume o cálculo. Os contratos formais ficam em `rattle-core/`.

## O que dá para fazer

- Desenho CAD: linha, polilinha, polígono, retângulo, círculo, ponto com cota, offset, medida, OSNAP e Ortho.
- Topografia: pontos XYZ, malha TIN, curvas de nível, perfil longitudinal e volumes de corte e aterro.
- Visão 3D do terreno.
- Importação de GeoJSON, DXF e CSV.
- Exportação de GeoJSON, DXF e pacote QGIS (`.zip` com `.qgs`).
- Dois projetos de exemplo: Loteamento Serra Verde e Trecho Rodoviário MG-010.

## Rodar localmente

```sh
npm install
npm run build
npm run preview
```

O build usa `base: "./"`. O pacote em `dist/` funciona na raiz do site e também em um subcaminho, desde que a URL termine com barra, por exemplo `https://exemplo.com/geocad/`.

## Motor Rust

```sh
cargo test --manifest-path rust-engine/Cargo.toml
npm run wasm
```

## Contratos Rattle

Veja `rattle-core/README.md`.
