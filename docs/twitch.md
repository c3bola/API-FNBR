# Twitch: login, pacotinhos na live e overlay

Quem assina o Clubinho com o benefício `cardsLive` dá pacotinhos do FortCards na própria live, por Pontos do Canal. A cota é do streamer; o espectador só precisa ter a Twitch ligada à conta do site.

## Preparação

1. No [console da Twitch](https://dev.twitch.tv/console/apps), abra o aplicativo e cadastre os endereços de retorno (OAuth Redirect URLs), exatamente assim:
   - `https://fortcards.me/twitch/retorno`
   - `https://<endereço do Elementário>/twitch/retorno`
   - para desenvolvimento, `http://localhost:4320/twitch/retorno` e `http://localhost:4300/twitch/retorno`
2. No `.env` da API: `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` e `TWITCH_WEBHOOK_SECRET` (de 10 a 100 caracteres, à sua escolha). `TWITCH_CALLBACK_URL` só é preciso se a API não estiver em `https://api.fortcards.me`. `TWITCH_MIN_POINTS_COST` não é mais lida.
3. Aplique as migrações `056_twitch.sql`, `057_stream_packs.sql` e `058_stream_strategy.sql` antes de publicar a API.
4. No painel, ligue em Streamers > Twitch e defina as quantidades de cada plano em Clubinho > Planos.

A Twitch só entrega avisos em https na porta 443. Em desenvolvimento, sem um endereço público, a conferência de cada canal (10 minutos) ainda busca os resgates pendentes.

## Regras

- **Cota.** Conta pacotinhos, não cards. `stream_coupon_quota` e `stream_star_quota` de cada versão de plano, por ciclo (`cycle_days`). É contada nos resgates entregues desde o início do ciclo: não há saldo guardado, por isso não acumula, e desconectar e conectar de novo não a devolve.
- **Preço.** O streamer escolhe, nunca abaixo do mínimo do painel. Subir o mínimo sobe os preços menores nos canais. Mudanças feitas na própria Twitch são aceitas, menos um preço abaixo do mínimo.
- **Estratégia de cada streamer** (`058`), em `/conta/streamer` ou na própria Twitch: preço, pacotinhos por live (`max_per_stream`) e resgates por pessoa em cada live (`max_per_viewer`), separados para o cupom e a estrela. Zero deixa sem limite. Quem faz valer é a Twitch. A equipe só decide o preço mínimo e a cota dos planos.
- **Só com a live no ar** (`only_live`, ligado de início). Fora dela, os resgates ficam pausados. Vale a hora do resgate: o que foi pedido durante a live é entregue mesmo que ela acabe antes. A Twitch avisa o começo e o fim (`stream.online` e `stream.offline`, sem permissão extra), e a API confere de novo a cada 10 minutos e antes de recusar.
- **Um resgate, um pacotinho.** Gasta 1 da cota do streamer, e quantos cards saem segue o plano de quem resgatou (“Cards por pacotinho”), com as chances de `fortcards.draw.ts`: o sorteio é o mesmo de `/card` (`drawPack` em `fortcards.wallet.ts`). O primeiro card fica em `fk_id_card` e os outros em `extra_cards`. O que o espectador pode receber segue `receiverOf`, como em qualquer pacotinho.
- **Recusas devolvem os pontos:** `unlinked`, `quota`, `cost`, `disabled`, `own`, `empty`, `account`, `offline` (fora da live) e `gone` (já resolvido na Twitch).
- **Quem ainda não jogava** ganha o álbum na primeira entrega.

## Perfil público e missões

- **“Sou streamer”** (`is_streamer`), em `/conta/streamer`, começa desligado. Só com ele ligado o perfil público dos dois sites mostra o ícone da Twitch, com o link do canal. Ter a Twitch ligada à conta não basta, e um canal bloqueado pela equipe não aparece.
- **Missões:** `accounts` (quantas contas estão ligadas, sejam quais forem; o Telegram de quem usa o bot já conta), `twitch` (só a Twitch ligada, criada no painel), `live_coupon` e `live_star` (resgates entregues) e `follow` (seguir um canal). As quatro que vêm prontas (`accounts`, `live_coupon`, `live_star` e `follow`) nascem desligadas.
- **Seguir um canal.** A Twitch só conta quem segue um canal ao próprio dono dele. Por isso a conferência usa a autorização do streamer, com a permissão `moderator:read:followers`; quem conectou antes dela precisa conectar de novo. Sem um canal escolhido na missão, valem os canais conectados de quem assina o Clubinho e ligou “Sou streamer”, e deixar de seguir depois não tira a recompensa.
- **Um canal escolhido.** A missão guarda `twitch:<ID do canal>` e aceita qualquer pessoa com “Sou streamer” ligado, também fora do Clubinho. Quem não tem o benefício dos pacotinhos conecta só com `moderator:read:followers` (`can_give_cards = FALSE`), sem recompensas, cota nem overlay. Quem deixa de seguir perde a recompensa, com a mesma regra das missões do Telegram, e a recupera ao seguir de novo. A conferência é feita nas missões e a cada 6 horas; um canal que não pode ser conferido não pune ninguém.

## Como um resgate anda

1. `POST /webhooks/twitch` confere a assinatura sobre os bytes recebidos e a idade da mensagem, grava o resgate uma vez pelo ID da Twitch e responde.
2. `twitch.redemptions.ts` decide numa transação só: cards, cota e aviso do overlay valem juntos. A linha do streamer é travada, e dois resgates simultâneos não passam da cota.
3. Depois da transação, a Twitch é avisada (aprovado ou pontos de volta), com novas tentativas por 3 dias. `is_settled` nulo quer dizer que se desistiu, e o painel mostra isso.
4. A cada 10 minutos por canal, a rotina valida a autorização, refaz as assinaturas do webhook, busca resgates perdidos e deixa as recompensas como devem estar (`syncRewards`).

Um resgate com mais de 2 minutos é consultado na Twitch antes da entrega, porque o streamer pode já ter devolvido os pontos.

## Segurança

- As autorizações ficam cifradas (AES-256-GCM) com uma chave derivada de `TWITCH_CLIENT_SECRET`. Trocá-lo pede que os streamers conectem de novo.
- O endereço do overlay é `https://fortcards.me/overlay#<chave>`. A chave depois do `#` não chega ao servidor do site; ela dá acesso apenas a esses avisos e pode ser trocada na página do streamer.
- O login não pede nenhuma permissão. Só conectar o canal pede `channel:manage:redemptions` e `moderator:read:followers`.
- União de contas: igual para Telegram, Google e Twitch, com ou sem Telegram. O Clubinho vai junto (`absorb` em `vips.service.ts`); só não dá quando as duas têm o mesmo tipo de login. Cada Google e cada Twitch soma os cards uma vez (`fortcards.merge.ts`).

## Testes

`test/twitch.test.cjs` e `test/twitch.postgres.test.cjs`, este com uma Twitch de mentira. `TWITCH_API_URL` e `TWITCH_AUTH_URL` só existem para isso.
