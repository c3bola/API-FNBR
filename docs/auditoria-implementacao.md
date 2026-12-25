# Implementação da auditoria

Situação do plano em `AUDITORIA_E_PLANO_FNBR_CLAUDE.md` em 20/12/2026. Os comandos e regras do legado estão em `legacy-bots-map.md`.

## Situação por etapa

| Etapa | Situação |
|---|---|
| 1 · P0 | Feita: caixa separado por público, piso de acesso dos comandos, papel conferido no grupo de origem, presença por bot e grupo |
| 2 · Permissões e logs | Feita: telas **Permissões** e **Logs** em cada bot, com resultado de entrega |
| 3 · Respostas | Pilotos `/jardim`, `/warn` e `/caixa` com prévia. Os demais comandos do FortMe aceitam texto, imagem e botões, sem variáveis próprias |
| 4 · Ferramentas | Feita, menos o que está em "Ficou de fora" |
| 5 · Elementário | Feita: três temas (No Corre, Assuma o Controle, Caçadores de Tesouro), com rascunho, prévia, publicação e volta de versão |
| 6 · Cópia de bot | Feita. Falta o teste com um bot real do Telegram |
| 7 · VIP e divulgação | Feita: planos com versões, cotas, divulgação nos grupos e no canal. Falta o teste no Telegram |
| 8 · Votação VIP | Feita, desligada por padrão em todos os grupos. Falta o teste no Telegram |
| Correções da equipe (20/12) | Feitas, descritas abaixo. Falta publicar o código |
| 9 · Liberação | Falta publicar o código e acompanhar em um bot e um grupo por vez |

## Regras do Clubinho

**Planos.** Simples (R$ 3,00, sem divulgação), Elite (3), Lendas (6) e Surreal (12 e 1 no canal), editáveis em **Clubinho**. Elite, Lendas e Surreal não têm preço definido. Editar um plano cria uma versão nova; quem já assina passa a ela no próximo pagamento, ou na hora se o administrador marcar essa opção. Os assinantes atuais ficaram no Simples.

**Cota.** O saldo é um só, somando todos os grupos, e volta a cada ciclo (30 dias). A cota do canal é separada.

**Divulgação nos grupos.** Foto com legenda e `#div`, `#divulgacao` ou `#pub`, em grupo oficial. A unidade só é gasta depois de o bot fixar a mensagem.

**Divulgação no canal.** A mesma foto no privado do GuardaOi. O pedido vai ao grupo de atendimento, onde um administrador aprova, recusa ou transforma em atendimento. O que é publicado é a versão enviada, mesmo que a pessoa edite a mensagem depois.

**Votação de banimento.** Um assinante ativo responde à mensagem com `/ban`. A pessoa fica em silêncio durante a votação (10 minutos, ajustável por grupo) e é banida por tempo indefinido com três votos além do pedido. Votam só assinantes ativos, presentes no grupo do Clubinho e com o benefício ligado. Administradores podem vetar. Quem for banido recorre pelo atendimento. Cada benefício pode ser retirado de um membro em **Clubinho**, com motivo. Responder à mensagem de boas-vindas do GuardaOi vale como responder a quem entrou.

**Chamado aos administradores.** `#adm`, `#admin`, `/adm` e `/admin` respondem com o texto do extra `#adm`. Em resposta a alguém, vêm também **Banir** (só Super Admin) e **Cancelar** (a equipe, ou quem chamou enquanto não houver votos). Onde a votação está ligada, o caso vai para o tópico de votações do Clubinho como conferência (`kind = 'report'`): ninguém é silenciado, não há mensagem no privado, e três votos banem. Cada pessoa abre até três conferências por dia; o chamado em si não tem limite.

**Cargo do Clubinho.** Grupo com tópicos recebe só a tag de membro (`setChatMemberTag`, precisa do direito `can_manage_tags`), que não deixa falar com o grupo fechado. Nos demais, continua o cargo sem poderes. Canais e o grupo de logs não recebem cargo, e a conferência geral retira dali os cargos sem poder de quem não é Super Admin. Cargos com poder, dados por pessoas, não são tocados.

**Parceiros.** O programa acabou. O histórico continua no banco e `/parceiro` virou apelido de `/divulgar`.

## Correções de 20/12/2026

**Elementais.** A raridade é de cada variação, no painel e no site (a coluna do elemental continua só para a versão anterior da API). A arte pode ser excluída e um elemental desativado pode voltar. No bot antigo 95 variações eram "Special", que não é raridade do jogo: elas começam com a raridade do elemental.

**Temas.** Cada temporada publicada traz banner e rodapé próprios. O Capítulo 8 usa o visual geral do site, porque não há arte dele.

**Acesso ao painel.** SuperAdmin vê tudo. Os demais veem só o que foi liberado para eles em **Membros**, por área e por bot. Quem já era Admin começou com o que tinha; um Admin novo começa sem nada. O papel Admin continua valendo nos comandos do Telegram.

**Moderação.** Um moderador promove sozinho no Clubinho. Banir direto é só de SuperAdmin; os demais abrem votação. Banimento ou silêncio de assinante vale em todos os grupos (o silêncio, menos no Clubinho) e suspende os benefícios enquanto durar. Denúncia entre dois assinantes silencia os dois até a decisão da equipe. Uma liberação só é registrada depois que o Telegram confirma.

**Comandos de volta.** `/sub`, `/extra` e `/extradel`, só para administradores; `/extralist` também voltou a ser da equipe.

**Logs.** A equipe pode editar pelo painel a mensagem de log já enviada.

**Bloqueios.** Um endereço cadastrado alcança subdomínios e tudo abaixo dele, e `https://t.me/+` barra qualquer convite, como no bot antigo.

**Histórico do GuardaOi antigo.** Já importado: 1.946 banimentos, 1.314 silenciamentos, 14 advertências, 89 atendimentos (9 abertos), entradas, aceites das regras, 20 bloqueios e os destinos do atendimento. As punições entram encerradas, com o selo "Histórico do bot antigo", porque o registro não prova que ainda valem. Em **Membros**, **Liberar no Telegram** desfaz uma delas. A importação cadastrou 4.180 pessoas, com a data do primeiro registro, por isso o total de membros do painel subiu. Repetir não duplica: `npm run db:import-guardaoi -- --only=historico,atendimento,bloqueios,canais`.

## Publicação

As sete migrações, o histórico, os extras, os nomes, os canais do GuardaOi antigo e o catálogo de cosméticos já estão no banco de produção. A versão antiga da API continua funcionando com eles; no gateway antigo, `/parceiro` deixa de responder até a publicação.

1. Publicar a API e reiniciar o processo.
2. Publicar e reiniciar o `image-worker`. Sem ele, **Ver imagem final** não responde.
3. Publicar e reiniciar o gateway. Ele só inicia cópias se `PUBLIC_WEBHOOK_URL` estiver definido.
4. Rodar `npm run webhooks:set` no gateway: a presença depende de `my_chat_member`.
5. Publicar o painel e o site. A prévia do tema abre `https://elementario.fortcards.me` dentro do painel, então o servidor do site não pode bloquear quadros (`X-Frame-Options` ou `frame-ancestors`) vindos do domínio do painel.
6. Em **Permissões**, usar **Conferir no Telegram** em cada bot para preencher a presença.

## Configuração antes de usar

| Recurso | O que falta |
|---|---|
| Planos | Definir o preço de Elite, Lendas e Surreal |
| Votação | Colocar o GuardaOi no grupo do Clubinho como administrador com permissão de gerenciar tópicos e ligá-lo lá. O bot cria o tópico no primeiro pedido e o registra. Depois, ligar a votação em cada grupo, na aba Moderação |
| Divulgação nos grupos | GuardaOi com permissão de fixar mensagens |
| Atendimento | Confirmar que o GuardaOi é administrador do grupo de atendimento; os tópicos já estão registrados |
| Divulgação no canal | Registrar o canal `noticias`, com o GuardaOi podendo publicar nele |
| Logs | Opcional: registrar `log:votacao` |

Começar por um grupo de teste: nada disso rodou ainda contra o Telegram real.

## Ficou de fora

- Divisão automática de mosaicos grandes em várias imagens. A prévia avisa quando as cartas ficam pequenas demais.
- Desfazer e refazer, guias e distribuição de camadas no Fabric.
- Arquivar mídias e ver onde cada uma é usada.
- Falar em grupo fechado e ignorar o modo lento: o Telegram não tem essa isenção por pessoa.
- Opinar nas decisões da comunidade, como benefício de plano.
