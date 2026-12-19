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
| `tag` | Título personalizado de até 16 caracteres para assinantes do Clubinho |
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
| `regulamento` | Envia o regulamento dos sorteios |
| `assinatura`, `pix`, `caixa`, `settag`, `help` | Consulta de assinatura, dados de pagamento, caixa do mês atual, escolha de título (até 16 caracteres) e ajuda |
| Administração (migrada para o Painel) | `novosorteio`, `sorteios`, `participantes`, `register`, `setcusto`, `sub`, `assinaturas`, `suspend`, `setbase`, `sincronizarsub`, `revogesub`, `newadm`, `admins`, `adduser`, `log` — removidos do bot e gerenciados pelo Dashboard (`fn_admin_panel`) |

Rotina diária: avisa quem vence em 3 dias, expira as vencidas e remove o cargo no Telegram.

`/renovar` era citado no `/start` sem existir; não foi portado. `/sorteio` (versão antiga em
Firebase) virou alias de `/novosorteio`.
