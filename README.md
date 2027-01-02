# GeoCAD Civil

Autor e coordenação: Sandro Laudares. Contato: [Laudares@pucminas.br](mailto:Laudares@pucminas.br). Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas. Código: [https://github.com/sandrolaudares/geocad-civil](https://github.com/sandrolaudares/geocad-civil).

GeoCAD Civil é uma ferramenta web de código aberto para desenho CAD e engenharia civil, integrada ao QGIS. A versão 2.4.0 abre o campus PUC Minas Coração Eucarístico como gêmeo digital 3D navegável, com edificações nomeadas, áreas de esporte, piscina, museu e terreno. O aplicativo roda no navegador, sem instalação, em português do Brasil e em inglês. O seletor PT | EN fica no cabeçalho. Um navegador que não está em português abre em inglês, a escolha fica salva e `?lang=en` abre a interface em inglês. No celular e no tablet, o mapa ocupa a maior parte da tela: o menu reúne as ações do cabeçalho, as etapas rolam na horizontal, as ferramentas CAD ficam numa barra inferior com alvos grandes, e camadas e painéis abrem em folhas. No desenho 2D, um toque coloca o ponto, a pinça aproxima, o modo Mover vista arrasta com um dedo e Concluir (ou um toque longo) encerra a polilinha. Na visão 3D, um dedo orbita e a pinça controla o zoom.

English documentation: [README.en.md](README.en.md).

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
- Importação de COG e GeoTIFF, de arquivo local ou de URL HTTPS com pedidos por intervalo. A georreferência e o SRC vêm das tags do arquivo; o arquivo de mundo (.tfw/.wld) é só reserva. MDT de elevação entra no terreno; imagem RGB entra como fundo georreferenciado na planta. Compressões usuais: Deflate, LZW e JPEG.
- Importação de COPC (LAS 1.4 com VLR COPC e hierarquia), de arquivo local ou de URL HTTPS, lendo só os nós e níveis necessários. O SRC vem do WKT ou das GeoKeys. A classe 2, quando existe, alimenta o terreno.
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
- Importação de LAS/LAZ, COPC com leitura por octree e LOD, COG/GeoTIFF de elevação e de MDT ASCII ESRI.

Os algoritmos seguem a abordagem do projeto aberto lidar-rs, de Qiusheng Wu (<https://github.com/opengeos/lidar-rs>, crate `lidar` em <https://crates.io/crates/lidar>, documentação em <https://lidar-rs.opengeos.org>), e o artigo Wu, Lane, Prenger e Zhang, *Open-source, high-performance nested depression delineation and fill-and-spill inundation simulation* (EarthArXiv, DOI 10.31223/X5PN9K). O código-fonte do lidar-rs é MIT; o binário publicado incorpora richdem sob GPL-3.0, então o GeoCAD Civil reimplementa os algoritmos no próprio motor MIT e credita o projeto e o artigo. A leitura LAS/LAZ usa os crates `las` (MIT) e `laz` (Apache-2.0). COG/GeoTIFF usa `geotiff.js` (MIT), COPC usa `copc` (MIT) e `laz-perf` (Apache-2.0), e a reprojeção usa `proj4js` (MIT). Os avisos de terceiros estão em [NOTICE](NOTICE).

Exemplos públicos com CORS e pedidos por intervalo, sem arquivo de mundo:
- COG MDT KyFromAbove: `https://kyfromabove.s3.us-west-2.amazonaws.com/elevation/DEM/Phase2/N160E220_2023_DEM_Phase2_cog.tif`
- COPC KyFromAbove: `https://kyfromabove.s3.us-west-2.amazonaws.com/elevation/PointCloud/Phase2/N160E220_LAS_Phase2.copc.laz`

### Fase 3 — Platôs, taludes e redes

- Platôs a partir de polígono fechado, com cota de projeto ou equilíbrio automático corte=aterro.
- Taludes independentes de corte e aterro, banquetas com altura, largura e declividade de drenagem.
- Encontro do talude com a TIN (saia de aterro e crista de corte), hachuras de talude na planta, malha 3D e volumes de corte, aterro, saldo, área e altura máxima.
- Redes de drenagem pluvial e esgoto sanitário: PV, BL e caixa, tubulações de DN 150 a DN 1500, Manning, tensão trativa, recobrimento, perfil longitudinal e quantitativos de vala.
- Exportação dos quantitativos em CSV e do platô e da rede em GeoJSON e DXF, com notas na prancha ABNT.

### Canais abertos e hidrologia da bacia

- Delineação da bacia contribuinte a partir de um exutório na TIN ou no MDT, ou polígono desenhado/importado. Área, comprimento do talvegue, declividade média e desnível.
- Tempo de concentração por Kirpich, California Culverts Practice / Chow e Giandotti.
- Chuva de projeto pela equação IDF `i = K·T^a/(t+b)^c`, com tempo de retorno e coeficientes editáveis. As pré-definições são exemplos; o engenheiro deve usar a IDF local.
- Vazão de pico com escolha automática: método racional para bacias pequenas (limite padrão 2 km², configurável), racional modificado e SCS-CN / hidrograma unitário TR-55 para bacias maiores. C e CN ponderados por uso do solo editável.
- Canal com eixo e greide, seções trapezoidal, retangular, triangular, circular aberta e composta. Manning: profundidade normal e crítica, Froude, velocidade, borda livre, tensão de arraste e velocidade admissível por revestimento. Dimensionamento da largura ou da profundidade para a vazão de projeto.
- Seções com lâmina d'água, corte e aterro contra o terreno e volume ao longo do canal.
- Relatório PDF, CSV das seções, DXF/DWG do canal e GeoJSON da bacia e do canal.

### GeoCAD Topo — georreferenciamento de imóvel rural

- Importação de pontos XYZ/CSV, Leica GSI, IDX/IDEX, DBX quando o job é SQLite, HeXML, Topcon, South, Trimble JobXML, DC 10.70 e .job. O DBX clássico XCF/X01 não tem especificação pública; o .job da Trimble também não, e a leitura segue o enquadramento aberto do OpenFieldView.
- Poligonais aberta, fechada e enquadrada, com fechamento angular e linear, ajustes de Bowditch, das projeções e por mínimos quadrados, irradiação e nivelamento trigonométrico.
- Leitura de RINEX 2.11/3.x, linha de base estática com dupla diferença, tentativa de fixação inteira, teste de razão e importação IBGE-PPP. A conferência MGBH–MGJP de 7 dez 2026 ficou float, com erro de 0,53 m no vetor da linha de base frente às coordenadas oficiais SIRGAS.
- Cadastro SIGEF: código do vértice, tipo M/P/V, método, sigmas, limites, confrontantes e dados do imóvel.
- Área e perímetro no Sistema Geodésico Local, com comparação UTM e LTM.
- Planilha ODS do SIGEF, validação, memorial, cartas de anuência, monografia, relatório e planta INCRA.
- Divisão e unificação de glebas, conversões SAD 69, Córrego Alegre, SIRGAS 2000, UTM, LTM, RTM e SGL, inclusive grades NTv2 do IBGE.
- Pacote QGIS com GeoPackage e estilos em `layer_styles`, planta INCRA em PDF, DXF e DWG, e importação/exportação de shapefile, KML e CAR.

A amostra Fazenda Fictícia Boa Vista é um imóvel fictício, só para demonstração.

### BIM e gêmeo digital

- Aba **BIM / Gêmeo digital**: importação IFC2x3 e IFC4 (STEP `.ifc`) no motor Rust/WASM, com árvore espacial Sítio > Edificação > Pavimento > Elementos, propriedades e Psets.
- Georreferência por `IfcMapConversion` e `IfcProjectedCRS`. Sem mapa, o usuário posiciona, rotaciona e escala o modelo com ponto de referência e SRC SIRGAS 2000 / UTM.
- Cena 3D com o modelo BIM, TIN/MDT, nuvem COPC, corredor, redes e canal. Seleção, inspetor, filtro por classe, isolar, ocultar, plano de corte e medição.
- Exportação civil para IFC4 (`IfcAlignment`, `IfcRoad`, `IfcPipeSegment`, `IfcGeographicElement` ou `IfcBuildingElementProxy`), glTF/3D Tiles, GeoJSON e CSV.
- Gêmeo digital: sensores de nível, vazão, chuva e recalque por CSV/JSON ou URL HTTP, limiares, alerta, linha do tempo e painel por ativo. O nível do canal é comparado à borda livre; a vazão, à capacidade de Manning.
- Interoperabilidade QGIS: GeoPackage e GeoJSON com propriedades, para abrir junto do pacote QGIS já existente.
- O leitor IFC, a tessellação, a conversão de unidades e os limiares ficam no `rust-engine/`, com contratos em `rattle-core/bim.rattle`. Arquivos grandes são lidos em lote, com LOD e, acima de 1,5 MB, em Web Worker.

O exemplo **Gêmeo digital — drenagem e edificação exemplo** coloca uma casa de operação IFC, gerada pelo próprio GeoCAD, no terreno da bacia do canal, com série simulada de sensores e um alerta de nível.

O exemplo **PUC Minas — Campus Coração Eucarístico** abre com `?sample=puc-minas`. O pacote estático em `public/samples/puc-minas/` só é lido quando o exemplo abre. A cena usa SIRGAS 2000 / UTM 23S (EPSG:31983), com órbita, vista de cima, caminhada a 1,7 m, bicicleta nos caminhos, minimapa e botão de RV quando o navegador oferece WebXR. Cada edificação do campus é clicável e tem um nome flutuante. O nome vem do OpenStreetMap; se não houver nome, o rótulo diz que a edificação está sem nome e cita o identificador OSM. A lista lateral busca a edificação e leva a câmera até ela.

Fontes do campus, todas abertas:
- Limite, edificações, caminhos, campos, quadras, pista, piscina, estacionamentos, praças e áreas verdes: OpenStreetMap, licença ODbL, © OpenStreetMap contributors. Extração de 2 jan 2027; o nó mais recente do recorte é de 6 nov 2026.
- Altura estimada e identificador municipal das edificações: Prodabel / Prefeitura de Belo Horizonte, camada EDIFICACAO, CC BY, levantamento aerofotogramétrico de 2015. A altura PBH é estimativa fotogramétrica e aparece marcada como estimada. Sem altura OSM nem PBH, usa-se um padrão de 8 m, também marcado como estimado.
- Terreno: curvas de nível de 1 m da PBH / Prodabel (CC BY), interpoladas em grade de 5 m e aplainadas sob edificações, campos, piscina e estacionamentos. O MDT 2015 está catalogado sem URL direta de arquivo aberto. Se o WFS de curvas falhar, o pipeline tenta ANADEM e, por último, Copernicus GLO-30.
- Árvores isoladas: nenhum nó `natural=tree` no campus neste recorte, e o inventário municipal SIIA-BH não está publicado como download aberto. Nenhuma árvore foi inventada.
- Fotos de rua: Mapillary, CC BY-SA 4.0, atribuição “Imagem © Mapillary / contribuidores, CC BY-SA 4.0”. O recorte bruto tinha 14 936 imagens. 34 caem dentro do limite do campus (25 jan 2021 a 22 mai 2021; 32 de kaart_1 e 2 de EngMurilloCarvalho). Com 20 m de folga nas ruas de acesso ficam 1 053; depois de rarear a cerca de 8 m por sequência, o exemplo guarda 489 pontos em `mapillary.json`, só com id, lon/lat, data, rumo, autor e sequência. A foto abre pelo embed oficial, sem token no repositório. Um visualizador MapillaryJS só liga se a pessoa colar o próprio token, guardado no navegador.

Para repetir a extração: `python3 scripts/fetch-puc-minas.py` e `python3 scripts/filter-puc-mapillary.py`.

Oito projetos de exemplo acompanham o aplicativo, além da fazenda fictícia: Loteamento Serra Verde, Trecho Rodoviário MG-010, Rodovia Vicinal — Estrada do Parque (600 m), Loteamento Completo — Platô Industrial + Rede de Drenagem, Bacias Aninhadas — Depressões e Fill-Spill, Canal de drenagem — bacia exemplo, Gêmeo digital — drenagem e edificação exemplo e PUC Minas — Campus Coração Eucarístico.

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

## English

The full English documentation is in [README.en.md](README.en.md).
