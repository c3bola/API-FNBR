# Jogos

O primeiro jogo é a **Corrida Infinita** (`infinito`). O lugar principal é o Telegram: o `/games` do FortMe envia a mensagem do jogo, e a partida roda ali dentro. O site do Elementário (`/jogos/infinito`) é a segunda opção. Nos dois a pessoa ganha pontos e troca por cupons, estrelas e V-Bucks do FortCards.

## No Telegram

É a plataforma de jogos do Telegram, a mesma do GameBot. Para cada bot:

1. No BotFather, `/newgame`: aceitar as regras, escolher o bot, mandar título, descrição, a capa de 640 × 360 (`capa-telegram.jpg`, na página Telegram do painel) e `/empty` no lugar do GIF. O último passo é o nome curto.
2. Escrever o mesmo nome curto em Jogos > Telegram. Bot sem nome curto mostra só o link do site.
3. No BotFather, `/setinline`, para o botão “Desafiar amigos”.

O toque em Jogar passa por `POST /bot-games/launch`, que guarda a conversa (`tb_game_launch`) e devolve o endereço da página `/telegram/jogo/{code}#acesso=<token>`. O token vale 12 horas e só abre as rotas `/elementario/me/games` e `/elementario/me/game-runs`.

O ranking de cada grupo sai das partidas abertas naquela conversa, reconhecida pelo `chat_instance` do Telegram. `GET /elementario/me/games/{code}/chat-ranking` devolve os 20 primeiros e quem está em volta da pessoa, da semana ou de sempre (`period`). O placar que aparece ao entrar é o da conversa. Partida aprovada vai para o placar do Telegram (`games.telegram.ts`), em segundo plano, com até 8 tentativas. Recusada depois pela equipe, o placar volta ao melhor que restou. 

A equipe vê e zera o placar de cada grupo em `/jogos/<código>/placares` do painel (`games.groups.ts`). O placar atual de uma conversa é só um período, guardado em `tb_game_chat_reset.counted` por jogo, bot e conversa: valem as partidas que terminaram dentro dele (`countedNow` e `afterReset` em `games.store.ts`), e nenhuma é copiada nem apagada. O Telegram recebe zero de quem estava no placar e, dali em diante, todo envio daquela conversa vai com `force`, porque o novo recorde pode ser menor que o antigo. Conversas privadas não aparecem na página. Ao zerar, as partidas saem também de “Todos os grupos” e do recorde da pessoa; prêmios, compras, missões, o total que libera personagens e os pontos da loja ficam.

**O site é um placar como os outros**, com bot e conversa `site` (`SITE` em `games.store.ts`): histórico, restauração e reinício automático valem para ele. `GET .../ranking?place=site` só conta partidas do site, e `place=telegram` junta todos os grupos.

**Aparelho.** Cada partida guarda `device` (`mobile`, `desktop` ou nulo nas antigas) e `is_ranked` (migração `078`). O site diz o aparelho ao começar e ao terminar, e um teclado ou mouse usado na corrida vira `desktop`; a API confere com o `User-Agent` (`games.device.ts`). Dá para forjar: serve para separar os rankings, e não como prova. Com `config.ranking.groupDevice` em `mobile`, o padrão, uma partida do Telegram no computador vale pontos, missões e recorde, mas não entra no ranking do grupo nem no Telegram. `is_ranked` é decidido no fim da partida: mudar a escolha não refaz as antigas.

**Posição da tela.** Deitado, o celular mostra mais da pista. Com `config.ranking.portraitOnly` (ligado por padrão, aba Telegram do jogo) a corrida pausa num celular ou tablet deitado e só continua em pé (`mustTurn` em `Stage.tsx`); num computador nada muda. Cada partida guarda `orientation` (migração `080`): `portrait`, `landscape`, `mixed` (virou por mais de meio segundo no meio) ou nulo nas antigas. Ela vem do site, então também dá para forjar: serve para a equipe decidir ao rever, e nada é recusado sozinho.

**Nova temporada** (`games.seasons.ts`, `tb_game_season`) fecha de uma vez todos os placares, também os de conversas privadas, e, se a equipe pedir, zera os pontos não gastos, guardados em `tb_game_season_points`. Quem está devendo continua devendo. Dá para desfazer por 30 dias.

Ao zerar, o período fechado vira uma linha de `tb_game_chat_season`, que fica 30 dias no histórico (`GROUP_HISTORY_DAYS`). Restaurar junta esse período ao atual: contam as partidas dos dois, e cada pessoa fica com a melhor. O Telegram só recebe os placares restaurados na hora se a equipe pedir, porque ele pode avisar na conversa o de cada pessoa.

O reinício automático (`tb_game_chat_schedule`, regras em `games.group-schedule.ts`) é diário, semanal, quinzenal ou mensal, no horário de Brasília. Há um padrão por jogo e uma escolha por grupo, que vale mais; nenhum vem ligado. A API confere a cada 30 segundos e fecha o placar na hora marcada, e não na hora em que conferiu: uma API parada à meia-noite não muda de que placar é cada partida. Uma escolha nova só vale do próximo horário em diante.

Quem saiu dos rankings do Elementário joga, mas não aparece no grupo, a não ser que escolha aparecer nos jogos: a escolha feita no jogo (`show_in_ranking`, `PUT /elementario/me/games/{code}/visibility`) vale mais que a do Elementário, e só para os jogos. Ao aparecer, o melhor placar de cada conversa vai para o Telegram; ao sair, o placar é zerado lá.

A mensagem “Fulano marcou X” é do próprio Telegram, quando a pessoa passa do recorde dela naquela conversa. O bot não manda outra.

## Fases

A cada `stageMetres` metros um portal leva à fase seguinte, com outro cenário e o que é dele: trampolins, esteiras de turbo, ventos, ilhas que se movem ou caem e perigos próprios. `difficulty` diz quanto a pista aperta de uma para a outra, `speedGrowth` continua acelerando depois da velocidade máxima (até 35% a mais) e `stageBonus` vale no placar. Tudo sai da semente da partida: não muda a conferência.

Os enfeites da pista não mudam o jogo: `freeDecor` em `view.ts` esconde o que ficaria atrás de um perigo, de um trampolim ou perto de um portal. A câmera (`camera.ts`) abre a vista para a plataforma mais baixa dos próximos metros e deixa livre a faixa dos botões.

O motor conta a fase pela distância, e o portal entra no trecho seguinte, em média 26 metros depois. O desenho usa o portal como divisa (`sky` e `dressed` em `view.ts` do Elementário): o cenário novo só aparece do lado de lá dele. A velocidade e a gravidade da fase continuam mudando no metro exato.

## Placar e ranking

O placar tem três partes, e a API as guarda em `tb_game_run`: distância (metros e portais), coleta (`haul`) e estilo (`style`). Quem coleta em seguida sobe a sequência até `comboMax`, que multiplica só a coleta; sem pegar nada por `comboSeconds`, ela cai um nível. A cada `comboStep` coisas ela sobe um nível: uma moeda conta uma, e letra, elemental e perigo passado raspando contam `chainLetter`, `chainElemental` e `chainClose`. Pular um obstáculo por pouco vale `closeCall`.

Os elementais (`bananaPower`, `rochaPower`) multiplicam também os metros e os portais, até `distanceMax`. Cada portal vale `stageBonusStep` a mais que o anterior, de `stageBonus` até `stageBonusMax`. Uma partida gravada sem estas regras é refeita com os valores de antes.

O ranking é um só, pelo placar, e mostra metros, moedas, elementais e palavras de cada corrida. Placares de antes desta regra continuam valendo.

**Central de pontos** (`/jogos/<código>/pontos` do painel): reúne tudo o que dá placar, os multiplicadores e a conversão em pontos da loja. `POST /games/{code}/score-trial` (`games.score-trial.ts`) refaz as últimas 150 partidas aprovadas com os valores da tela, sem gravar nada. Uma regra nova de placar entra em `SCORE_SOURCES` ou `SCORE_LIMITS` do painel. O padrão é moeda 1, metro 0,5, elemental e letra 2 e teto de 2×: um placar alto quase sempre vem dos multiplicadores.

## Deslize e obstáculos

O deslize (`slide()` do motor) baixa o corpo por `dashSeconds`, acelera `dashPower` por cento e espera `dashWait` até o próximo. Embaixo de uma barra ele dura até ela passar, no ar segura a queda, e o pulo o interrompe. As barras (`bar`, trecho `bars`) aparecem a partir da segunda fase, na proporção de `barRate`, e também se passam por cima, com o pulo duplo. Com `dashSeconds` em zero, o botão e as barras somem. Um deslize pedido até 12 instantes antes de poder acontecer fica guardado (`SLIDE_BUFFER` em `loop.ts`) e sai assim que der; pular ou pausar o esquece.

Ele viaja na mesma lista dos toques: um pulo é o instante `t`, e um deslize no instante `t` é `-t - 1`. Leia o instante sempre com `tickOf`.

O corpo que se machuca tem 130 px, e o desenho, perto de 163. Para pegar (moedas, letras, elementais, prêmios e itens de velocidade) vale o corpo inteiro, dos pés ao alto da cabeça, mais baixo durante o deslize (`canGrab`). Antes valia o corpo que se machuca, e um item na altura da cabeça passava sem ser pego. Por isso o que pede pulo fica acima da cabeça (`over`). `playerSize` (75 a 130%) muda o desenho e os dois corpos juntos. `hazardSize` aumenta o desenho e a área que machuca juntos, até o maior tamanho que um pulo simples ainda passa (`fit`). `airHeight` é o espaço livre embaixo do que fica no alto.

## A palavra FORTCARDS

As letras entram na ordem, uma a cada `letterEvery` metros (zero desliga). A que passou volta mais à frente. Elas não usam o sorteio da pista: ficam fora do caminho dos perigos e longe das bordas. A cada palavra a distância cresce `letterGrowth` por cento, até a quarta (18, 27, 40 e 60 metros). Completar vale `wordBonus`, sem multiplicar, e leva a uma invasão. Sem rival, a pessoa volta para a própria pista.

Entre a palavra e a chegada há um voo na diagonal, de `rideSeconds`: segurar sobe, soltar desce (`ride` no motor). Os aros do caminho são só desenho, e nada do voo vale placar. É o tempo que uma busca de partidas ao vivo teria.

## Invasão

1. **Subida** (`phase: 'rise'`): a pessoa sobe num card até a tela clarear. Não há controle, moeda, metro nem placar.
2. **Encontro** (`phase: 'arena'`): o infinito se abre sobre o rival, com uma luz até ele, e a pessoa cai ao lado. É uma plataforma reta, sem perigos, em que os dois correm a `arenaSpeed` da velocidade. Depois do 3, 2, 1 (`countSeconds` cada), seguem com a mesma velocidade.
3. **Corrida**: vai até um cair ou a pessoa completar outra palavra. O rival cai onde caiu de verdade, `rivalSeconds` depois do encontro.

O que faz um passar o outro são os itens de velocidade (`gearEvery`, `gearPower`, `gearSeconds`): um acelera e o outro atrasa só quem pega. São da pista, e a gravação do rival também passou por eles.

| Placar | Quanto | Limite |
|---|---|---|
| Cair à frente | `entryRate` % dos metros pulados | `entryMax` por invasão e `entryTotal` por corrida |
| Ultrapassar | `overtakeBonus` | Uma vez por invasão |
| Vencer | `invasionBonus` | Uma vez por invasão |

Nada disso multiplica, e os metros pulados não contam como corridos. O rival pode estar até `entryReach` metros à frente ou atrás. A sequência e os elementais, juntos, multiplicam no máximo `multiplierMax`. Todos estes números estão em Corrida e fases, no painel.

O rival não está jogando naquele instante: é o último minuto de uma corrida aprovada (`tb_game_ghost`, a semente e a posição a cada 6 instantes). O motor só lê uma lista de posições (`Rival`), então uma corrida ao vivo poderia entrar por ali um dia, com a conferência refeita a partir do que os dois enviaram.

- `pickRivals` (`games.rivals.ts`) escolhe até 4 pessoas ao começar a corrida, do mesmo chat primeiro, de até 14 dias, e só quem aparece nos rankings. Vão com a partida, para a conferência usar os mesmos.
- **Corridas de treino** (`games.training.ts`): a API joga e grava até 5 corridas por pista, de 450 a 2200 metros, e refaz a lista em até um minuto quando a pista muda. Entram depois das pessoas, com o nome “Treino”. `trainingRivals` diz quantas; zero desliga.
- Só servem corridas feitas com os mesmos números da pista: mudar Corrida e fases recomeça a lista. O que só muda pontos e tempos não recomeça.
- `invaded` guarda, de cada rival, a soma de encontrou (1), passou (2) e venceu (4).
- Quem foi invadido vê no menu quem passou por ele (`tb_game_invasion`), e não perde nada.

## Segredo

A subida que dá o personagem secreto (`phase: 'climb'` no motor). Quem atravessa `climbGates` portais seguidos no ar e deslizando sai da pista, uma vez por corrida. A tela clareia e a pessoa sobe: segurar leva para a direita, e soltar, para a esquerda.

| Altura | O que acontece |
|---|---|
| Até `climbMeet` (100 m) | Só sobe, a `climbRush` por cento da velocidade |
| `climbMeet` | O dono do segredo aparece subindo |
| De `climbThrow` (110 m) a `climbLeave` (180 m) | Ele joga os perigos da pista. Encostar elimina, e escudo e poderes não protegem |
| `climbMetres` (200 m) | A subida para, e ele está lá comemorando |

- Nada da subida vale placar, metros ou letras. Quem é eliminado fica com o placar que já tinha, e quem chega ao alto volta ao mesmo ponto da pista.
- O sorteio do que cai é à parte, pela mesma semente: a pista seguinte não muda. Entre uma coisa e outra há sempre tempo de desviar, mesmo com `climbEvery` menor (`throwTicks`).
- `result().secret` e `tb_game_run.secret` (migração `071`): 0 não entrou, 1 entrou, 2 chegou ao alto.
- A entrega está em `games.secret.ts`. O personagem com `unlock: 'secret'` (um só, e nunca música nem paraquedas) vai para `tb_game_character` quando a corrida é aprovada, sai se ela for recusada e volta se for aprovada de novo. Pontos não o abrem.
- Quem já tem leva `isSecretKnown` nas regras da partida: sobe de novo, não ganha nada, e no alto uma chuva que cobre a largura toda elimina.
- Até descobrir, `SiteGame` manda o nome `secret.name` (“???”), a dica (`hint`, escrita em Personagens) e `climbGates` em zero: no treino não há subida. Depois, o nome vem em `kept` da conta. Com o personagem desligado, ninguém sobe.
- Os números estão em Corrida e fases, grupo Segredo, onde a prévia pode começar direto na subida (`view: 'climb'`). As frases estão em Textos e guia, grupo Segredo.
- A missão `game_secret` conta as corridas aprovadas com `secret = 2`, também as de quem já tinha o personagem.

O desenho está em `climb.ts` e em `ascent` de `view.ts`. O clarão cresce e some devagar, e com “Menos movimento” a tela escurece em vez de clarear.

A página Segredo do painel (`games.secret-stats.ts`) mostra quantas pessoas chegaram a cada etapa e as tentativas de quem chegou perto: começou a subir ou parou a um portal. Cada partida conferida guarda os portais seguidos e a altura (`secret_gates` e `secret_height`, medidos por `games.secret-progress.ts`). As antigas são medidas aos poucos, pelos toques, enquanto eles existirem. Quem já tinha o personagem não conta.

## Correção dos placares da revisão 4

Na primeira versão o voo e os multiplicadores davam placar demais. `npm run db:fix-game-scores` refaz essas corridas com os mesmos toques e o motor da época, só com a conta corrigida (`database/game-scores-r4/engine.cjs`), e mostra o antes e o depois. Com `-- --confirm=<banco>` grava, numa transação: placar, pontos, saldo e placar do Telegram. O valor antigo fica em `original_score` e `original_points`, e repetir não corrige de novo. Se alguém já tiver gastado pontos que sairiam, nada é gravado e o nome aparece. As que esperam a equipe continuam esperando. Precisa da migração `070`.

## Atualizar o jogo aberto

`GET /elementario/games/{code}/version` diz a versão dos ajustes, do motor e da atualização forçada. O jogo pergunta a cada minuto fora da corrida e ao perder. Ajustes salvos são buscados sem recarregar. “Forçar atualização”, na Visão geral do painel, ou um motor novo, recarrega a página: sozinha no menu, e pelo botão “Atualizar e jogar” na tela de derrota. Nunca no meio de uma corrida, e uma vez só por versão (`version.ts` do Elementário).

## Desenho e desempenho

- O fundo é desenhado nas medidas da vista parada (`atRest` em `view.ts`): afastar a vista com a velocidade não o empurra. Isso fazia os cenários correrem para a frente e voltarem perto do portal, onde a velocidade muda.
- O portal corta também a plataforma: um lado em cada cenário.
- `cache.ts` guarda céus e brilhos prontos. As camadas do fundo são decodificadas e reduzidas ao tamanho da tela em `layers.worker.ts`, fora do caminho do jogo, e as do próximo cenário ficam prontas antes de ele aparecer.
- O jogo só abre com os botões, as molduras e o fundo do primeiro cenário prontos, com uma barra de carregamento. As imagens dos menus ficam guardadas: antes eram baixadas de novo a cada volta da corrida, e a tela da derrota aparecia sem elas.
- A vista da corrida (`camera.ts`) acompanha o piso, e não cada pulo. Num pulo muito alto ela se afasta até caberem a pessoa e o piso, e na queda vai para o piso em que a pessoa vai cair (`floorUnder`). Se não couberem os dois, o piso vem antes da cabeça. Isso vale também com “Menos movimento”, porque sem o piso não dá para jogar; o fundo não se mexe junto.
- `effects.motion` (0 a 200%) controla o vaivém das camadas, o fundo que acompanha os pulos e a câmera que se afasta. “Menos movimento”, nos Ajustes do jogo, zera tudo isso naquele aparelho.
- O personagem tem um tamanho só em todos os movimentos: a folha de extras usa a mesma escala da folha normal.
- `Pace` baixa a definição num aparelho que não acompanha.

## Proporções e ajustes de cada pessoa

- **Proporções** (`config.layout`, página do mesmo nome no painel): tamanho e lugar do que é só desenho, como o botão Jogar, o rodapé do menu, o placar, os botões da corrida, a câmera e as peças da pista. A lista, com o padrão e os limites, está em `games.layout.ts`. Só o que difere do padrão é guardado, e o site recebe a lista completa. Um item novo entra ali e no lugar que o usa no Elementário: na interface é a variável `--l-<chave>`, e na corrida é `part()` de `view.ts`. Nada disso muda a conferência. O tamanho do personagem muda, e por isso é um número da pista (`playerSize`).
- **Ajustes** (`prefs.ts` e `Tuning.tsx` do Elementário), no menu e na pausa: volume da música e dos efeitos, lugar, tamanho e transparência dos botões da corrida, saturação do jogo todo, do cenário e do personagem, e “Menos movimento”. Ficam só no navegador da pessoa e somam-se ao que o painel definiu. A prévia do painel não os usa.

## Prêmios na pista

Um cupom, uma estrela ou um card podem aparecer no alto, a partir da segunda fase. Cada fase sorteia cada prêmio pela chance do painel, no máximo um de cada por corrida e `perDay` por dia. O sorteio usa a semente, e a API só entrega o que a partida refeita pegou (`tb_game_prize`), depois de aprovada. O card segue as chances do pacotinho e conta como a origem `game`.

## Personagens, músicas e apoiadores

Cada um é grátis, liberado pelo total de pontos já ganhos (`total`, mesmo que gastos) ou comprado uma vez (`price`, guardado em `tb_game_character`). É só aparência. Pelo menos um ligado precisa ser grátis. A equipe pode criar outros no painel: a chave nasce do nome, começa com `x-` e não muda. O secreto está em [Segredo](#segredo). Os sete originais podem ser desligados, não excluídos. A ordem da lista é a do jogo, e `animation` é o movimento nos menus.

As músicas seguem as mesmas regras (`tb_game_track`); a original do jogo é sempre grátis.

O que a pessoa comprou ou já usou fica com ela, também o que era grátis (preço zero nessas tabelas). Desligado, some para os outros e continua para ela (`kept` da conta). Só vale do uso feito depois da migração `069`: antes, o que era grátis não ficava registrado. Excluir tira de todos.

Os códigos de apoiador aparecem no rodapé dos menus e numa tela própria, cada um com um personagem e uma fala. Quais entram vem do lugar “Jogos” (`games`) em Códigos de apoiador, que só aceita todos ou um grupo (migração `066`); sem regra salva, são todos os ativos. Um código sem configuração já entra, com a fala padrão. O rodapé troca de código a cada `rotateMinutes` (1 a 1440, pelo relógio, igual para todos) ou mostra o `fixedCodeId`; com o fixo desligado, vale o primeiro.

## No painel

`/jogos` lista os jogos e cada um tem as próprias páginas em `/jogos/<código>/<página>`. O menu lateral vem de `GET /games`: um jogo novo aparece sozinho. Os endereços antigos (`/jogos/corrida`, `/jogos?aba=files`) abrem os da Corrida Infinita.

Uma folha de personagem fora da medida é remontada no navegador ao ser enviada (`sprite-sheet.ts`): os desenhos são achados pela transparência, mudam de tamanho juntos e são realinhados. Precisa de fundo transparente e de todos os quadros separados.

## Missões do FortCards

Os tipos `game_*` contam corridas aprovadas de 100 metros ou mais, direto das partidas guardadas. `game_prize` conta os prêmios entregues, e `game_skin`, os personagens comprados. `game_word` conta palavras, e `game_invade`, `game_overtake` e `game_win`, rivais encontrados, ultrapassados e vencidos: a mesma pessoa conta uma vez por dia, e cada corrida de treino também. A migração `064` traz cinco exemplos desligados, a `070`, três de invasão, e a `071`, a do segredo.

## Do começo ao fim de uma partida

1. `POST /elementario/me/games/{code}/runs` cria a partida e devolve a semente e as regras. A semente define a pista inteira.
2. O site joga com o motor (`engine.ts`, 60 instantes por segundo) e anota os instantes em que o toque mudou: aperta, solta, aperta. O deslize entra na mesma lista, como número negativo.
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
| `robotic` | Pulos ou toques regulares demais, a partir de 40, somando até 20 partidas de 14 dias | Espera a equipe |
| `slow` | Muito mais relógio do que jogo, sem pausa que explique | Espera a equipe |
| `pauses` | Pausas demais | Espera a equipe |
| `gaps` | Faltaram os acompanhamentos | Espera a equipe |
| `high` | Placar acima do limite do painel | Espera a equipe |

Aprovar paga os pontos guardados na partida. Recusar uma aprovada os retira, mesmo que o saldo fique negativo. Bloquear uma pessoa a impede de jogar valendo pontos e de trocar.

**Placar diferente do que o navegador disse.** Quem altera o placar é sempre recusado com o motivo `score`. Sem esse motivo, a diferença é nossa: `original_score` (a correção da revisão 4) ou `full_score` (pontos reduzidos). O painel diz qual é, e só marca em vermelho a do navegador.

**Pontos reduzidos.** `PATCH /game-players/{userId}` com `isReduced` deixa a pessoa jogar sem aviso. Das partidas que terminarem dali em diante, o placar (`score`, que vale nos rankings, no Telegram e na missão de placar) e os pontos valem `rewards.reducedRate` (0,1), com os limites por partida e por dia reduzidos junto. `full_score` guarda o que ela fez, e é o que ela vê no fim da corrida, no recorde e nas próprias partidas; no ranking aparece o reduzido. `reducedPrizes` (0,1) multiplica a chance de cada prêmio aparecer, e `reducedQuests` (desligado) diz se as corridas contam nas missões (`counts_quests`). Voltar ao normal não refaz as partidas antigas.

**Leitura dos toques.** Cada partida guarda `leads` (a quantos instantes do perigo foi cada pulo do chão) e `reading`, a soma com as recentes da pessoa. Uma partida de 100 segundos tem só de 10 a 20 pulos do chão, e sozinha não chega aos 40. Partidas de antes da migração `073` não entram na soma.

**O que a conferência não pega:** um robô que jogue pelo navegador com erros parecidos com os de uma pessoa. Por isso os pontos têm máximo por partida e por dia, e cada moeda tem trocas por dia.

## Modo fácil

Quem está em `tb_game_easy_player` joga com `config.easy.rules` por cima das regras normais: velocidade, buracos, obstáculos e o que mais estiver em `EASY_KEYS`. As regras vão com a partida, então a conferência e o replay não mudam. A equipe põe as pessoas na página Modo fácil (ID do Telegram, @usuário ou ID da conta) ou por um botão em Partidas, e vale na próxima corrida.

- `hasRewards`, desligado de fábrica: sem pontos, prêmios, missões nem a subida do segredo.
- `inRanking`, desligado de fábrica: a corrida é guardada com `score` zero e o placar em `full_score`, e assim não entra em ranking nenhum nem no Telegram. A pessoa vê o próprio recorde, à parte do recorde no modo normal.
- Com os dois desligados, uma suspeita não segura a corrida. Uma prova continua recusando.
- A pista é outra, então os rivais são só de outras pessoas no modo fácil. Sem nenhum, completar a palavra dá só o placar.

## Mudar o motor

O mesmo arquivo existe na API e no Elementário. Copie a mudança para os dois e aumente `ENGINE_REVISION`: quem está com o site antigo aberto recebe o pedido para recarregar, e partidas de outra versão deixam de poder ser vistas no painel. Publique a API antes do site. `TRACK_REVISION` só muda quando a mesma semente passa a dar outra pista: ela aposenta as gravações dos rivais.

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
