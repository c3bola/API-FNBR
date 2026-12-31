# Jogos

O primeiro jogo é a **Corrida Infinita** (`infinito`). O lugar principal é o Telegram: o `/games` do FortMe envia a mensagem do jogo, e a partida roda ali dentro. O site do Elementário (`/jogos/infinito`) é a segunda opção. Nos dois a pessoa ganha pontos e troca por cupons, estrelas e V-Bucks do FortCards.

## No Telegram

É a plataforma de jogos do Telegram, a mesma do GameBot. Para cada bot:

1. No BotFather, `/newgame`: aceitar as regras, escolher o bot, mandar título, descrição, a capa de 640 × 360 (`capa-telegram.jpg`, na página Telegram do painel) e `/empty` no lugar do GIF. O último passo é o nome curto.
2. Escrever o mesmo nome curto em Jogos > Telegram. Bot sem nome curto mostra só o link do site.
3. No BotFather, `/setinline`, para o botão “Desafiar amigos”.

O toque em Jogar passa por `POST /bot-games/launch`, que guarda a conversa (`tb_game_launch`) e devolve o endereço da página `/telegram/jogo/{code}#acesso=<token>`. O token vale 12 horas e só abre as rotas `/elementario/me/games` e `/elementario/me/game-runs`.

O ranking de cada grupo sai das partidas abertas naquela conversa, reconhecida pelo `chat_instance` do Telegram. `GET /elementario/me/games/{code}/chat-ranking` devolve os 20 primeiros e quem está em volta da pessoa, da semana ou de sempre (`period`). O placar que aparece ao entrar é o da conversa. O ranking global, que junta todo mundo, é o mesmo do site. Partida aprovada vai para o placar do Telegram (`games.telegram.ts`), em segundo plano, com até 8 tentativas. Recusada depois pela equipe, o placar volta ao melhor que restou. 

Quem saiu dos rankings do Elementário joga, mas não aparece no grupo, a não ser que escolha aparecer nos jogos: a escolha feita no jogo (`show_in_ranking`, `PUT /elementario/me/games/{code}/visibility`) vale mais que a do Elementário, e só para os jogos. Ao aparecer, o melhor placar de cada conversa vai para o Telegram; ao sair, o placar é zerado lá.

A mensagem “Fulano marcou X” é do próprio Telegram, quando a pessoa passa do recorde dela naquela conversa. O bot não manda outra.

## Fases

A cada `stageMetres` metros um portal leva à fase seguinte, com outro cenário e o que é dele: trampolins, esteiras de turbo, ventos, ilhas que se movem ou caem e perigos próprios. `difficulty` diz quanto a pista aperta de uma para a outra, `speedGrowth` continua acelerando depois da velocidade máxima (até 35% a mais) e `stageBonus` vale no placar. Tudo sai da semente da partida: não muda a conferência.

O motor conta a fase pela distância, e o portal entra no trecho seguinte, em média 26 metros depois. O desenho usa o portal como divisa (`sky` e `dressed` em `view.ts` do Elementário): o cenário novo só aparece do lado de lá dele. A velocidade e a gravidade da fase continuam mudando no metro exato.

## Placar e ranking

O placar tem três partes, e a API as guarda em `tb_game_run`: distância (metros e portais), coleta (`haul`) e estilo (`style`). Quem coleta em seguida sobe a sequência até `comboMax`, que multiplica só a coleta; sem pegar nada por `comboSeconds`, ela cai um nível. Pular um obstáculo por pouco vale `closeCall`. O ranking é um só, pelo placar, e mostra metros, moedas, elementais e palavras de cada corrida. Placares de antes desta regra continuam valendo.

## A palavra FORTCARDS

As letras entram na ordem, uma a cada `letterEvery` metros (zero desliga). A que passou volta mais à frente. Elas não usam o sorteio da pista: ficam fora do caminho dos perigos e longe das bordas. Completar vale `wordBonus` e abre um voo de `flightSeconds`, em que nada derruba, sobre uma trilha de cards. Depois começa outra palavra.

## Invasão

Depois do voo, a pessoa cai na pista de outra, 50 metros atrás, com a fúria: por `invasionSeconds` corre 30% mais e nada a derruba. O que o rival pegou antes some da pista, menos as letras, que são dos dois. Ultrapassar vale `invasionBonus`.

O rival não está jogando naquele instante: é o maior trecho de uma corrida aprovada (`tb_game_ghost`, a semente e a posição a cada 6 instantes, a partir de 400 metros). Ao vivo, seria preciso uma conexão aberta entre os dois celulares, e tirar itens de alguém mudaria uma pista que a API precisa refazer igual.

- `pickRivals` (`games.rivals.ts`) escolhe até 3 ao começar a corrida: gente do mesmo chat primeiro, depois as mais recentes, de até 14 dias, e só quem aparece nos rankings. Vão com a partida, para a conferência usar os mesmos.
- Só servem corridas feitas com os mesmos números da pista: mudar Corrida e fases recomeça a lista. Sem rival, fica só o voo.
- Quem foi invadido vê no menu quem passou por ele (`tb_game_invasion`), e não perde nada.

## Atualizar o jogo aberto

`GET /elementario/games/{code}/version` diz a versão dos ajustes, do motor e da atualização forçada. O jogo pergunta a cada minuto fora da corrida e ao perder. Ajustes salvos são buscados sem recarregar. “Forçar atualização”, na Visão geral do painel, ou um motor novo, recarrega a página: sozinha no menu, e pelo botão “Atualizar e jogar” na tela de derrota. Nunca no meio de uma corrida, e uma vez só por versão (`version.ts` do Elementário).

## Desenho e desempenho

- O fundo é desenhado nas medidas da vista parada (`atRest` em `view.ts`): afastar a vista com a velocidade não o empurra. Isso fazia os cenários correrem para a frente e voltarem perto do portal, onde a velocidade muda.
- O portal corta também a plataforma: um lado em cada cenário.
- `cache.ts` guarda céus e brilhos prontos. As camadas do fundo são decodificadas e reduzidas ao tamanho da tela em `layers.worker.ts`, fora do caminho do jogo, e as do próximo cenário ficam prontas antes de ele aparecer.
- `Pace` baixa a definição num aparelho que não acompanha.

## Prêmios na pista

Um cupom, uma estrela ou um card podem aparecer no alto, a partir da segunda fase. Cada fase sorteia cada prêmio pela chance do painel, no máximo um de cada por corrida e `perDay` por dia. O sorteio usa a semente, e a API só entrega o que a partida refeita pegou (`tb_game_prize`), depois de aprovada. O card segue as chances do pacotinho e conta como a origem `game`.

## Personagens, músicas e apoiadores

Cada um é grátis, liberado pelo total de pontos já ganhos (`total`, mesmo que gastos) ou comprado uma vez (`price`, guardado em `tb_game_character`). É só aparência. Pelo menos um ligado precisa ser grátis. A equipe pode criar outros no painel: a chave nasce do nome, começa com `x-` e não muda. Os seis originais podem ser desligados, não excluídos. A ordem da lista é a do jogo, e `animation` é o movimento nos menus.

As músicas seguem as mesmas regras (`tb_game_track`); a original do jogo é sempre grátis.

O que a pessoa comprou ou já usou fica com ela, também o que era grátis (preço zero nessas tabelas). Desligado, some para os outros e continua para ela (`kept` da conta). Só vale do uso feito depois da migração `069`: antes, o que era grátis não ficava registrado. Excluir tira de todos.

Os códigos de apoiador aparecem no rodapé dos menus e numa tela própria, cada um com um personagem e uma fala. Quais entram vem do lugar “Jogos” (`games`) em Códigos de apoiador, que só aceita todos ou um grupo (migração `066`); sem regra salva, são todos os ativos. Um código sem configuração já entra, com a fala padrão. O rodapé troca de código a cada `rotateMinutes` (1 a 1440, pelo relógio, igual para todos) ou mostra o `fixedCodeId`; com o fixo desligado, vale o primeiro.

## No painel

`/jogos` lista os jogos e cada um tem as próprias páginas em `/jogos/<código>/<página>`. O menu lateral vem de `GET /games`: um jogo novo aparece sozinho. Os endereços antigos (`/jogos/corrida`, `/jogos?aba=files`) abrem os da Corrida Infinita.

Uma folha de personagem fora da medida é remontada no navegador ao ser enviada (`sprite-sheet.ts`): os desenhos são achados pela transparência, mudam de tamanho juntos e são realinhados. Precisa de fundo transparente e de todos os quadros separados.

## Missões do FortCards

Os tipos `game_*` contam corridas aprovadas de 100 metros ou mais, direto das partidas guardadas. `game_prize` conta os prêmios entregues, e `game_skin`, os personagens comprados. A migração `064` traz cinco exemplos desligados.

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

Depois de mudar o motor, grave de novo as demonstrações do guia: em `API-FNBR/src`, `npx tsc && node ../scripts/record-game-demos.cjs`.

## Imagens e sons

As vagas estão em `games.assets.ts`, com a medida de cada arquivo. Os originais saem de `game/assets`, na raiz do workspace:

```bash
python API-FNBR/scripts/pack-infinito-assets.py game/assets
```

As peças da pista podem ser fixas ou uma tira animada (`config.sprites`, por vaga; uma arte trocada é fixa enquanto o painel não disser o contrário). O fundo de cada cenário é uma lista de camadas (`config.scenes`), cada uma com a própria velocidade; sem nenhuma, o jogo desenha o fundo. O fundo único de antes é lido como a primeira camada. Nada disso entra no motor: só muda o desenho.

As outras imagens têm um tamanho e os sons um volume (`config.sizes`, em %, só o que difere de 100). `canResize` da vaga diz quais aceitam: ficam de fora as peças com `sprite`, que têm o próprio tamanho, e o que segue o conteúdo (botões, molduras e fundos). No site, os menus usam as variáveis `--<vaga>-size` de `artOf`, e a corrida, `sizeOf` em `view.ts`.

A animação enviada em `effects/<elemental>` aparece centralizada no ponto em que o elemental foi pego, mais o deslocamento de `config.offsets` (em % do tamanho dela). A página “Posição dos efeitos” do painel ajusta os dois eixos, também arrastando na prévia.

O botão “Compactar imagens” do painel (`image-compress.ts`) converte no navegador as imagens enviadas para WebP e reduz as que passam da medida de cada vaga. Botões e molduras só mudam de formato, porque são cortados em pontos fixos.

Os paraquedas (`config.gliders`, compras em `tb_game_glider`) seguem a regra das músicas, e a imagem pode ser a do catálogo do Fortnite. A chegada acontece dentro da contagem do começo e não atrasa a partida; `effects.parachute` a desliga.

Para trocar um arquivo, use o painel (Jogos > Imagens e sons, Cenários ou Paraquedas). As medidas, a ordem dos quadros e os pedidos prontos para as artes que faltam estão em [jogos-artes.md](jogos-artes.md).

## Textos

`games.texts.ts` tem os nomes e as frases que o painel pode trocar, com o texto original e o tamanho máximo. Só o que difere é guardado (`config.texts`), e o site recebe todos prontos em `texts`. Os nomes das moedas em branco seguem o FortCards. O nome de cada elemental e personagem continua nos ajustes deles.

## Prazos

Os toques são apagados depois de 30 dias, menos os das partidas que ainda esperam a equipe. Partidas abandonadas saem em 2 dias. Placar, pontos e trocas ficam enquanto a conta existir.
