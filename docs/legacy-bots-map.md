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
| Administração | `addadmin`, `rmadmin`, `config`, `broadcast`, `sendrank`, `registertryhardimage`, `addtemporada`, `settemporada`, `addelemental`, `configelemental`, `buildcards`, `addcapaglobal`, `configmosaico` |

Nova temporada ativa a informada, desativa as demais e manda todos os elementais ao cofre.

Comandos inativos no legado e não portados: `manageFortGirls`, `manageJonesy`, `manageGroups`, `manager`.

## GuardaOi (`legacy/guardaOiBot`)

| Comandos | Regra |
|---|---|
| `ban`, `unban`, `mute`, `unmute`, `warn`, `editban` | Só administradores do bot. O banimento apaga a mensagem do alvo, registra o motivo e publica no tópico de log com botão para desfazer. `warn` bane ao atingir o limite do grupo (padrão 3) |
| `blacklist`, `rmblacklist` | Link bloqueado apaga a mensagem e bane o autor |
| `open`, `close`, `agendarnoturno`, `listagendamentos`, `nightmode*`, `openmessage`, `closemessage` | Horário de São Paulo, por grupo ou para todos. Membros do Clubinho continuam falando |
| `atendimento`, `fecharticket`, `rgatendimento`, `link` | Um atendimento aberto por usuário. As mensagens são repassadas nos dois sentidos |
| `addpartner`, `rmpartner`, `listpartners`, `partnerposts`, `parceiro` | Mídia com `#parceiro`/`#parceira` enviada por parceiro é fixada e contada |
| `extra`, `extradel`, `extralist` | Resposta a `#palavra`, com `{{user}}`, `{{username}}`, `{{userid}}` e botões |
| `livre` | Exige participar do canal de regras. Silenciamento manual não é liberado |
| `tag`, `settag`, `listclub`, `rmclub` | Títulos de até 16 caracteres |
| `config`, `logoi`, `listtopics`, `registergroup`, `unregistergroup`, `listgroups`, `groupstatus`, `addadmin`, `rmadmin`, `listadmins`, `myid`, `getidmsg`, `help` | Configuração |

Eventos automáticos: boas-vindas (apaga a anterior, mensagem própria no modo noturno), banimento
de quem já foi banido em outro grupo, detecção de caracteres árabes, orientais e russos em
mensagens e nomes, remoção de GIFs após o prazo configurado, abertura e fechamento noturnos.

Tópicos de log: boas-vindas, ban, liberação, warn, mute, detecção, erro, configuração, rotinas,
divulgação, clubinho e extra. Ficam em `bot_engine.tb_bot_channel` como `log:<tipo>`.

## Sorteio (`legacy/sorteioFnbr`)

| Comandos | Regra |
|---|---|
| `novosorteio` | Resposta a uma foto com legenda (`Título`, `Data do Sorteio`, `Tipo de Sorteio`, `Valor`, `Descrição do Prêmio`). Publica com botões, fixa e avisa os assinantes |
| Participar / Sortear / Cancelar | Uma participação por pessoa; grupos do Clubinho exigem assinatura ativa. Peso no sorteio: `1 / (1 + vitórias no grupo × 0,3)` |
| `sorteios`, `participantes`, `register`, `setcusto`, `regulamento` | `register` importa um sorteio encerrado a partir da mensagem final |
| `sub` | Resposta ao comprovante: padrão 30 dias, `DD/MM/AAAA#DD/MM/AAAA#valor` ou `meses#valor`. Prorroga a partir do fim da assinatura ativa e dá o título `clubinho` no grupo |
| `assinatura`, `assinaturas`, `suspend`, `sincronizarsub`, `revogesub`, `settag`, `pix` | Suspender cancela, rebaixa e avisa o usuário |
| `caixa`, `setbase` | Por mês de assinatura: sorteio = `min(valor, base) × %`, comunidade = `min(valor, base) × %` + excedente. O custo dos sorteios sai do mês. O mês atual usa assinantes ativos × base. Assinante comum só vê o mês atual |
| `newadm`, `admins`, `adduser`, `log`, `help` | Perfis `owner`, `admin` e `moderator`, globais ou por grupo |

Rotina diária: avisa quem vence em 3 dias, expira as vencidas e remove o cargo no Telegram.

`/renovar` era citado no `/start` sem existir; não foi portado. `/sorteio` (versão antiga em
Firebase) virou alias de `/novosorteio`.
