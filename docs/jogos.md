# Jogos do Elementário

O primeiro jogo é a **Corrida Infinita** (`infinito`). A pessoa joga em `/jogos/infinito` do Elementário, ganha pontos e troca por cupons, estrelas e V-Bucks do FortCards. O `/games` do FortMe mostra a capa, o título e a descrição, com o botão que abre a página.

## Do começo ao fim de uma partida

1. `POST /elementario/me/games/{code}/runs` cria a partida e devolve a semente e as regras. A semente define a pista inteira.
2. O site joga com o motor (`engine.ts`, 60 instantes por segundo) e anota os instantes em que o toque mudou: aperta, solta, aperta.
3. A cada 10 segundos, `POST /elementario/me/game-runs/{runId}/checkpoints` envia os toques novos. A API guarda a hora em que chegaram.
4. No fim, `POST /elementario/me/game-runs/{runId}/finish` envia a lista inteira. A API refaz a partida, compara e decide. Repetir o envio devolve o mesmo resultado, sem pagar de novo.

As regras de cada partida ficam em `tb_game_rules`: mudar os ajustes no painel não afeta uma partida em andamento nem a conferência das antigas.

## Conferência

| Motivo | O que é | Resultado |
|---|---|---|
| `score` | O placar do navegador não é o da partida refeita | Recusada |
| `desync` | Refeita, a partida acaba antes do que foi dito, ou os toques são impossíveis | Recusada |
| `speed` | Mais tempo de jogo do que de relógio | Recusada |
| `history` | Os toques do fim não são os que chegaram durante a partida | Recusada |
| `robotic` | Pulos ou toques regulares demais, a partir de 40 | Espera a equipe |
| `slow` | Muito mais relógio do que jogo, sem pausa que explique | Espera a equipe |
| `pauses` | Pausas demais | Espera a equipe |
| `gaps` | Faltaram os acompanhamentos | Espera a equipe |
| `high` | Placar acima do limite do painel | Espera a equipe |

Aprovar paga os pontos guardados na partida. Recusar uma aprovada os retira, mesmo que o saldo fique negativo. Bloquear uma pessoa a impede de jogar valendo pontos e de trocar.

**O que a conferência não pega:** um robô que jogue pelo navegador com erros parecidos com os de uma pessoa. Por isso os pontos têm máximo por partida e por dia, e cada moeda tem trocas por dia.

## Mudar o motor

O mesmo arquivo existe na API e no Elementário. Copie a mudança para os dois e aumente `ENGINE_REVISION`: quem está com o site antigo aberto recebe o pedido para recarregar, e partidas de outra versão deixam de poder ser vistas no painel. Publique a API antes do site.

## Imagens e sons

As vagas estão em `games.assets.ts`, com a medida de cada arquivo. Os originais saem de `game/assets`, na raiz do workspace:

```bash
python API-FNBR/scripts/pack-infinito-assets.py game/assets
```

Para trocar um arquivo, use o painel (Comunidade > Jogos > Imagens e sons).

## Prazos

Os toques são apagados depois de 30 dias, menos os das partidas que ainda esperam a equipe. Partidas abandonadas saem em 2 dias. Placar, pontos e trocas ficam enquanto a conta existir.
