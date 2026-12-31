<div align="center">

<img src="icon.svg" width="88" alt="">

# Nikiti Bus

**Os ônibus e as câmeras de trânsito de Niterói no mapa.**

### [Abrir o app](https://hashiramaz.github.io/nikiti-bus/)

<img src="docs/mapa.png" width="23%" alt="Mapa com todos os ônibus"> <img src="docs/linha.png" width="23%" alt="Linha 47 filtrada, com o trajeto"> <img src="docs/ponto.png" width="23%" alt="Próximos ônibus de um ponto"> <img src="docs/camera.png" width="23%" alt="Vídeo de uma câmera de trânsito">

</div>

## O que faz

- **Todos os ônibus municipais no mapa**, com número da linha e direção, atualizados a cada ~30 segundos.
- **Filtro por linha**, com o trajeto e os pontos de cada uma.
- **Previsão de chegada:** aproxime o mapa e toque em um ponto para ver os próximos ônibus.
- **Câmeras de trânsito:** 39 câmeras da NitTrans, com o último minuto gravado de cada uma.
- **Linhas, pontos e câmeras favoritos**, a um toque da tela inicial.
- **Modo claro e escuro**, conforme o celular.
- Sem cadastro, sem anúncios e sem rastreadores. Os favoritos ficam só no seu aparelho.

## Colocar na tela inicial

- **Android (Chrome):** menu ⋮ → *Adicionar à tela inicial*.
- **iPhone (Safari):** botão de compartilhar → *Adicionar à Tela de Início*.

## De onde vêm os dados

| O quê | Fonte |
|---|---|
| Posição dos ônibus | [Gêmeo Digital de Niterói](https://gemeo.niteroi.rj.gov.br/), `/api/realtime/stream` (SSE) |
| Trajetos e pontos | SIG da Prefeitura de Niterói, camadas `RotasMobNit` e `Paradas_de_Ônibus` (ArcGIS) |
| Câmeras | NitTrans, camada `NITTRANS_P_CAMERAS` (ArcGIS) e os vídeos exibidos no Gêmeo Digital |
| Mapa | [OpenFreeMap](https://openfreemap.org/), © OpenMapTiles, dados © colaboradores do OpenStreetMap |

Projeto pessoal e independente, **sem vínculo com a Prefeitura de Niterói ou com as empresas de ônibus**.

## Limitações

- As fontes são públicas, mas não encontrei documentação delas. Podem mudar ou sair do ar sem aviso.
- A previsão divide a distância pelo trajeto por 15 km/h, a velocidade mediana medida em 30/12/2026. Não considera trânsito nem horário, então é uma estimativa.
- A fonte não informa a hora do GPS. "Há X s" é o tempo desde a última atualização recebida.
- O ângulo enviado para os ônibus da TransNit não bate com o movimento deles. O app calcula a direção pelo deslocamento ou pelo trajeto.
- As linhas de cada ponto são deduzidas pela proximidade com o trajeto (30 m).
- Linhas intermunicipais não aparecem: não encontrei fonte aberta de GPS para elas.
- As câmeras não são ao vivo: cada vídeo é o último minuto gravado. A maioria pesa de 1 a 7 MB, mas algumas passam de 10 MB. O app troca de minuto sozinho até 5 vezes e depois pergunta.

## Rodar no computador

É um site estático, sem etapa de build:

```sh
python -m http.server 8080
```

Depois abra <http://localhost:8080>.

| Arquivo | Papel |
|---|---|
| `app.js` | Mapa, dados e interface |
| `geo.js` | Contas de posição sobre o trajeto |
| `vendor/` | [MapLibre GL JS](https://maplibre.org/) (BSD-3-Clause) |

## Agradecimentos

Ao [BusBit](https://github.com/dr-ozzy/busbit), app livre de transporte para Niterói e Rio, que mostrou o caminho até a fonte dos dados e inspirou a previsão por ponto. Nenhum código dele foi usado aqui.
