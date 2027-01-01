# Núcleo Rattle — contratos formais do GeoCAD Civil

Esta pasta guarda os contratos do núcleo de geometria e de engenharia civil.
Eles descrevem o que precisa ser verdade **antes** de um número aparecer no
desenho, no perfil ou no volume de terraplenagem.

| Arquivo | O que o contrato exige |
| --- | --- |
| `geometry.rattle` | Coordenadas finitas, triângulo não degenerado, área do cadarço `>= 0`, distância `>= 0`, azimute em `[0, 360)` |
| `tin.rattle` | Índices do triângulo dentro do vetor (`a < len && b < len && c < len`), interpolação com `min_z <= z <= max_z`, intervalo de curva positivo, nenhum NaN |
| `earthwork.rattle` | `cut >= 0` e `fill >= 0`, conservação `net == cut - fill`, funções `#[total]` (terminam e não entram em pânico) |
| `edit.rattle` | Raio de offset `> 0`, concordância não degenerada, hachura só em polígono fechado, escala ABNT da viewport `> 0` |
| `corridor.rattle` | Raio mínimo para a velocidade, clotoides sem sobreposição `θs,in + θs,out < Δ`, `K = Lv / \|A\|` válido, abaulamento e fechamento do offset |
| `grading_pipes.rattle` | Taludes positivos, banqueta com altura e largura positivas, daylight fechado, recobrimento `>= 0,90 m`, velocidade de Manning, tensão trativa e rede acíclica |
| `channel.rattle` | Área e talvegue positivos, tc e vazão positivos, velocidade do canal na faixa do revestimento, Froude em `(0, 3)`, borda livre e volumes de corte/aterro `>= 0` |
| `bim.rattle` | Coordenadas finitas, escala de MapConversion positiva, unidade de comprimento positiva, cadeia de colocação limitada, triângulo válido, GlobalId com 22 caracteres, schema IFC4 na exportação e limiares de sensor ordenados |

## Por que Rattle

A aula do Prof. Sandro Laudares resume o ponto: passar em teste não é provar.
O Rattle é a linguagem estilo Rust da Anthropic, com tipos dependentes,
cláusulas `requires` / `ensures` e `#[total]`. Em Rattle pleno, `f64` não
carrega NaN em silêncio — NaN só existe com opt-in explícito em
`MaybeNan<f64>`. Este núcleo não usa esse opt-in.

O caminho de adoção é gradual:

1. O motor que roda no navegador está em `rust-engine/`, escrito em Rust
   comum. Isso corresponde ao dialeto de partida `#![dialect(Rust)]`:
   a mesma sintaxe de ownership, e checagens de índice e de overflow em
   tempo de execução (pânico), em vez de prova na compilação.
2. Os arquivos `.rattle` desta pasta sobem o nível: cada função crítica
   declara o contrato. No compilador de pesquisa, a cláusula é uma
   proposição AnTT (`≡` para igualdade, `×` para “e”). Aqui a notação
   segue a da aula (`&&`, `>=`, `==`), para o contrato poder ser lido
   junto com o código do runtime.
3. O aplicativo web repete os mesmos predicados a cada cálculo e mostra
   o resultado no painel **Núcleo Rattle (Contratos Formais)**.

## Correspondência 1:1 com o runtime

| Contrato | Checagem no motor Rust/WASM e no fallback TypeScript |
| --- | --- |
| Coordenada finita | `X`, `Y` e `Z` não finitos são recusados; o resultado de erro não devolve NaN |
| Área não negativa | Memorial usa o valor absoluto do cadarço e rejeita área negativa |
| Azimute e distância | Distância `< 0` ou azimute fora de `[0, 360)` abortam o memorial |
| `a < len && b < len && c < len` | Todo triângulo da TIN é validado antes de ser desenhado |
| `min_z <= z <= max_z` | A cota interpolada é limitada às cotas dos três vértices |
| `cut >= 0 && fill >= 0` | Volumes negativos são tratados como falha de contrato |
| `net == cut - fill` | O saldo é comparado com a soma assinada das células |
| `#[total]` | Os laços percorrem vetores finitos; não há recursão aberta |

O selo da interface só fica verde quando essas checagens passam no projeto
ativo: zero NaN detectados, triângulos válidos e conservação de volume.

## Como o compilador nativo validaria estes contratos

O Rattle, no estágio atual de *research preview*, gera binário apenas para
**Linux x86-64**. Não há instalador oficial. O compilador se constrói a
partir do código-fonte (bootstrap de várias horas) e o arquivo de programa
usa a extensão `.rt`, não `.rattle`.

Fluxo previsto, depois que `rattle` existir em `PATH` numa máquina Linux
x86-64 com o modelo x86 ao lado:

```sh
# Renomear para a extensão que o compilador de pesquisa reconhece.
cp geometry.rattle geometry.rt
cp tin.rattle tin.rt
cp earthwork.rattle earthwork.rt

# Um crate Rattle declara contratos em src/*.rt e provas em proofs/.
# A compilação verifica o crate; um contrato aberto impede o binário.
rattle build --crate-name geocad_contracts --output geocad_contracts \
  geocad_contracts=src/lib.rt,core,std
```

Enquanto esse compilador não estiver disponível no ambiente, a garantia
operacional do produto é a checagem de runtime descrita acima, executada
pelo binário Rust compilado para WebAssembly. O dialeto Rust é a ponte:
o mesmo código pode receber contratos Rattle sem reescrever a geometria.

O Rattle ainda não é indicado para produção. O GeoCAD Civil usa os
contratos como especificação e confere cada um no motor que de fato
calcula a obra.
