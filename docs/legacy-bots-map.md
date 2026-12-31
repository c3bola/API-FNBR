# Mapa dos bots legados

Levantamento dos três bots em `legacy/`, usado como referência de paridade. A coluna de
comandos é a mesma semeada em `bot_engine.tb_command` (`src/database/bot_engine.sql`).

## Divisão de responsabilidades

- **Gateway:** tudo o que é Telegram (banir, restringir, fixar, apagar, promover, enviar).
- **API:** dados e regras. O gateway chama a API com `FNBR_API_TOKEN`; o painel, com JWT e papel `is_admin`.
- **image-worker:** renderização das imagens.

## FortMe (`legacy/fortMe`)

Grupos e usuários são registrados no primeiro contato. Cada comando pode ser desligado.

| Comandos | Regra |
|---|---|
| `fortme`, `fortgirl`, `jonesyme` | Uma skin por dia, por grupo. Votos ❤️/🎩 pelos callbacks `<comando>_(heart\|hat)_<id>` |
| `tryhardme` | Percentual do dia, sorteado uma vez por grupo; mídia `tryhard` ou `banana`, com variação para 100%. No privado é aleatório e não é gravado |
| `x1`, `x1stats` | Ataque vence fuga, defesa vence ataque, fuga vence defesa. Se os dois usaram `/tryhardme` no dia, 50% de chance de lobby especial com vencedor aleatório. Depois, 5% de crítico e 10% de falha. Um duelo ativo por dupla; expira em 30 minutos |
| `elementais`, `sprite`, `colecao`, `faltam`, `estatisticas`, `perfil`, `jardim`, `comparar` | Coleção por temporada ativa. Medalhas do jardim: 70% bronze, 80% prata, 100% ouro, 100% dominado platina |
| `ajuda`, `agradecer`, `guardioes`, `diario`, `configsprites` | Pedido de ajuda a quem tem o elemental, respeitando as preferências de DM e menção |
| `addcapa` | Só assinantes do Clubinho e administradores |
| Administração (migrada para o Painel) | `addadmin`, `rmadmin`, `config`, `broadcast`, `sendrank`, `registertryhardimage`, `addtemporada`, `settemporada`, `addelemental`, `configelemental`, `buildcards`, `addcapaglobal`, `configmosaico` — removidos do bot e gerenciados pelo Dashboard (`fn_admin_panel`) |

Nova temporada ativa a informada, desativa as demais e manda todos os elementais ao cofre.

Comandos inativos no legado e não portados: `manageFortGirls`, `manageJonesy`, `manageGroups`, `manager`.

## GuardaOi (`legacy/guardaOiBot`)

| Comandos | Regra |
|---|---|
| `ban`, `unban`, `mute`, `unmute`, `warn` | Atalhos operacionais no chat (só administradores do bot). O banimento apaga a mensagem do alvo, registra o motivo e publica no tópico de log com botão para desfazer. `warn` bane ao atingir o limite do grupo (padrão 3). Edição de motivo (`editban`) e lista negra (`blacklist`/`rmblacklist`) gerenciadas pelo Dashboard |
| `open`, `close` | Atalhos operacionais para abrir/fechar grupo no chat. Agendamento de modo noturno (`agendarnoturno`, `nightmode*`, `openmessage`, `closemessage`) gerenciado pelo Dashboard |
| `atendimento`, `fecharticket`, `link` | Um atendimento aberto por usuário. As mensagens são repassadas nos dois sentidos e a equipe também pode responder/encerrar pelo Dashboard. Vínculo de tópicos (`rgatendimento`) gerenciado pelo Dashboard |
| `parceiro` | No legado, mídia com `#parceiro`/`#parceira` enviada por parceiro era fixada e contada. O programa acabou: o comando agora é `/divulgar`, com as cotas do plano do Clubinho (ver `auditoria-implementacao.md`) |
| `extralist` | Lista `#palavras` disponíveis; resposta automática a `#palavra` com `{{user}}`, `{{username}}`, `{{userid}}` e botões. Cadastro e exclusão (`extra`, `extradel`) gerenciados pelo Dashboard |
| `livre` | Exige participar do canal de regras. Silenciamento manual não é liberado |
| `tag` | Título personalizado de até 16 caracteres para assinantes do Clubinho e Super Admins, que têm os benefícios de todos os planos sem assinar, menos os sorteios do Clubinho |
| `myid`, `help`, `listtopics` | Utilitários e registro rápido de tópicos de fórum. Configurações de grupos, canais de log e administradores (`config`, `logoi`, `registergroup`, `unregistergroup`, `listgroups`, `groupstatus`, `addadmin`, `rmadmin`, `listadmins`, `settag`, `listclub`, `rmclub`, `getidmsg`) gerenciadas pelo Dashboard |

Eventos automáticos: boas-vindas (apaga a anterior, mensagem própria no modo noturno), banimento
de quem já foi banido em outro grupo, detecção de caracteres árabes, orientais e russos em
mensagens e nomes, remoção de GIFs após o prazo configurado, abertura e fechamento noturnos.

Tópicos de log: boas-vindas, ban, liberação, warn, mute, detecção, erro, configuração, rotinas,
divulgação, clubinho e extra. Ficam em `bot_engine.tb_bot_channel` como `log:<tipo>`.

## Sorteio (`legacy/sorteioFnbr`)

| Comandos | Regra |
|---|---|
| Participar / Sortear / Cancelar | Botões inline dos sorteios publicados pelo Dashboard. Uma participação por pessoa; grupos do Clubinho exigem assinatura ativa. Peso no sorteio: `1 / (1 + vitórias no grupo × 0,3)` |
| `regulamento` | Envia o regulamento escrito no painel (Clubinho > Sorteios > Regulamento) |
| `assinatura`, `pix`, `caixa`, `settag`, `help` | Consulta de assinatura, dados de pagamento, caixa do mês atual, escolha de título (até 16 caracteres) e ajuda |
| Administração (migrada para o Painel) | `novosorteio`, `sorteios`, `participantes`, `register`, `setcusto`, `sub`, `assinaturas`, `suspend`, `setbase`, `sincronizarsub`, `revogesub`, `newadm`, `admins`, `adduser`, `log` — removidos do bot e gerenciados pelo Dashboard (`fn_admin_panel`) |

Rotina diária: avisa quem vence em 3 dias, expira as vencidas e remove o cargo no Telegram.

`/renovar` era citado no `/start` sem existir; não foi portado. `/sorteio` (versão antiga em
Firebase) virou alias de `/novosorteio`.

## FortCards (`legacy/fortCards`)

| Comandos | Regra |
|---|---|
| `card` (`pacotinho`) | Só no privado, como `estrela`, `capa` e `tarefas`. Gasta um cupom e sorteia uma skin da Loja de Itens. O quarto pacotinho do dia dá uma estrela, até o limite de uma |
| `estrela` | Gasta uma estrela e sorteia uma skin do Passe de Batalha |
| `album`, `capa` | Álbum da pessoa e escolha da capa, que cria o álbum. `/album <número>` mostra um card que a pessoa tem (novo) |
| `saldo`, `tarefas` (`missoes`) | Cupons, estrelas e V-Bucks; missões, pagas uma única vez |
| `trocar` | Nos grupos, respondendo a alguém: até três cards de cada lado, 30 minutos para aceitar. No privado: oferta de um card por outro, com prévia, publicada no canal `trocas` e aceita por qualquer pessoa em até 7 dias |
| `clube` (novo) | Só no privado e só para assinante ativo do Clubinho: entrega uma skin do Clube Fortnite por mês (quantidade nas Configurações). Essas skins não saem em pacotinho e só são trocadas entre dois assinantes ativos |
| `start`, `ajuda`, `apoie`, `sobre` (`squad`) | `/start` e `/ajuda` existem em mais de um bot: nos grupos só respondem com o @ do bot (`/ajuda@…`) e só quem pediu vê |
| Administração (migrada para o painel) | Cards, capas, missões, bônus, extrato e trocas: página **Coleção de Cards** do bot. Banir, ligar e desligar o bot, textos e grupos: páginas comuns a todos os bots |

Os cupons grátis valem às 03:15, 09:15, 15:15 e 21:15 de Brasília e param no limite de 12. O bot antigo anunciava 00:15 e creditava em outro horário.

O que não foi portado: a oferta do bot antigo não chegava a concluir a troca, e agora conclui; a loja de V-Bucks nunca existiu; as capas eram arquivos do Telegram do
bot antigo e precisam ser enviadas de novo. Os cards ganharam o desenho no Fabric (`fortcards_card` e `fortcards_trade`) no lugar das imagens prontas.
O card tem quatro modelos prontos (Clássico, o padrão, Medalha, Órbita e Pôster); cada comando escolhe o seu em Recursos.

Eventos (Natal, Páscoa, Verão...) e grupos do painel reúnem cards para filtrar e para liberar ou recolher em lote. O catálogo não diz o evento de uma skin:
`fortcards.events.ts` classifica pelo conjunto, pelo nome e pelo código interno, e o que alguém corrige no painel nunca é desfeito.

O tutorial do `/ajuda` voltou a ter as artes do bot antigo, a assinatura do rodapé do card é um ajuste do painel e a imagem da troca usa as camadas do PSD original.
A loja (`/loja` no site) é nova: vende, com os V-Bucks da coleção, os cards das skins que estão na loja do jogo.

A coleção começa do zero: nada do bot antigo é importado. Os cards nascem do catálogo de cosméticos, sozinhos, e o botão **Trazer skins novas** do painel adianta isso.

### Para colocar no ar

1. Publicar a API (que aplica as migrações), o gateway, o painel e o site.
2. Os cards são criados e liberados sozinhos quando a API inicia e depois da atualização diária do catálogo. A origem vem da lista do bot antigo (`fortcards.origins.ts`); nas temporadas mais novas, conferir no painel os cards marcados com **Conferir origem**, que podem ser do Passe de Batalha.
3. Gerar um token novo no BotFather e gravá-lo em `bot_engine.tb_bot.bot_token` (bot `fortcards`). O antigo está nos arquivos do legado.
4. No painel, enviar ao menos uma capa e vincular o canal `trocas`. Dar ao bot administração nesse canal e nos canais das missões.
5. Em **Configurações**, usar **Ativar bot**, que registra o webhook.
