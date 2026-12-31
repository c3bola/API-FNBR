# Jogos

O primeiro jogo é a **Corrida Infinita** (`infinito`). O lugar principal é o Telegram: o `/games` do FortMe envia a mensagem do jogo, e a partida roda ali dentro. O site do Elementário (`/jogos/infinito`) é a segunda opção. Nos dois a pessoa ganha pontos e troca por cupons, estrelas e V-Bucks do FortCards.

## No Telegram

É a plataforma de jogos do Telegram, a mesma do GameBot. Para cada bot:

1. No BotFather, `/newgame`: aceitar as regras, escolher o bot, mandar título, descrição, a capa de 640 × 360 (`capa-telegram.jpg`, na aba Telegram do painel) e `/empty` no lugar do GIF. O último passo é o nome curto.
2. Escrever o mesmo nome curto em Comunidade > Jogos > Telegram. Bot sem nome curto mostra só o link do site.
3. No BotFather, `/setinline`, para o botão “Desafiar amigos”.

O toque em Jogar passa por `POST /bot-games/launch`, que guarda a conversa (`tb_game_launch`) e devolve o endereço da página `/telegram/jogo/{code}#acesso=<token>`. O token vale 12 horas e só abre as rotas `/elementario/me/games` e `/elementario/me/game-runs`.

O ranking de cada grupo sai das partidas abertas naquela conversa, reconhecida pelo `chat_instance` do Telegram. `GET /elementario/me/games/{code}/chat-ranking` devolve os 20 primeiros e quem está em volta da pessoa. Partida aprovada vai para o placar do Telegram (`games.telegram.ts`), em segundo plano, com até 8 tentativas. Recusada depois pela equipe, o placar volta ao melhor que restou. 

Quem saiu dos rankings do Elementário joga, mas não aparece no grupo, a não ser que escolha aparecer nos jogos: a escolha feita no jogo (`show_in_ranking`, `PUT /elementario/me/games/{code}/visibility`) vale mais que a do Elementário, e só para os jogos. Ao aparecer, o melhor placar de cada conversa vai para o Telegram; ao sair, o placar é zerado lá.

A mensagem “Fulano marcou X” é do próprio Telegram, quando a pessoa passa do recorde dela naquela conversa. O bot não manda outra.

## Personagens

Cada um é grátis, liberado pelo total de pontos já ganhos (`total`, mesmo que gastos) ou comprado uma vez (`price`, guardado em `tb_game_character`). É só aparência. Pelo menos um ligado precisa ser grátis.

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

## Textos

`games.texts.ts` tem os nomes e as frases que o painel pode trocar, com o texto original e o tamanho máximo. Só o que difere é guardado (`config.texts`), e o site recebe todos prontos em `texts`. Os nomes das moedas em branco seguem o FortCards. O nome de cada elemental e personagem continua nos ajustes deles.

## Prazos

Os toques são apagados depois de 30 dias, menos os das partidas que ainda esperam a equipe. Partidas abandonadas saem em 2 dias. Placar, pontos e trocas ficam enquanto a conta existir.
