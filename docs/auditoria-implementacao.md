# Implementação da auditoria

Situação do plano em `AUDITORIA_E_PLANO_FNBR_CLAUDE.md` em 19/12/2026. Os comandos e regras do legado estão em `legacy-bots-map.md`.

## Situação por etapa

| Etapa | Situação |
|---|---|
| 1 · P0 | Feita: caixa separado por público, piso de acesso dos comandos, papel conferido no grupo de origem, presença por bot e grupo |
| 2 · Permissões e logs | Feita: telas **Permissões** e **Logs** em cada bot, com resultado de entrega |
| 3 · Respostas | Pilotos `/jardim`, `/warn` e `/caixa` com prévia. Os demais comandos do FortMe aceitam texto, imagem e botões, sem variáveis próprias |
| 4 · Ferramentas | Feitos o menu, o Fabric por bot e a consulta ao catálogo de mídias. Falta a lista abaixo |
| 5 · Elementário | Feita: dois temas, com rascunho, prévia, publicação e volta de versão |
| 6 · Cópia de bot | Feita. Falta o teste com um bot real do Telegram |
| 7 · VIP e divulgação | Não iniciada: depende das decisões abaixo |
| 8 · Votação VIP | Não iniciada: depende das decisões abaixo e da etapa 7 |
| 9 · Liberação | Falta publicar o código e acompanhar em um bot e um grupo por vez |

## Falta na etapa 4

- Assistente de mosaico, tamanho e formatos da tela, e prévia desenhada pelo próprio worker.
- Criar e duplicar modelos no Fabric.
- Enviar e associar mídias, e usar o seletor de mídias nos editores. Hoje a central só consulta.

## Publicação

As quatro migrações e os dois importadores (extras e nomes do GuardaOi, catálogo de cosméticos) já rodaram no banco de produção. A versão antiga da API continua funcionando com eles.

1. Publicar a API e reiniciar o processo.
2. Publicar e reiniciar o gateway. Ele só inicia cópias se `PUBLIC_WEBHOOK_URL` estiver definido.
3. Rodar `npm run webhooks:set` no gateway: a presença depende de `my_chat_member`.
4. Publicar o painel e o site. A prévia do tema abre `https://elementario.fortcards.me` dentro do painel, então o servidor do site não pode bloquear quadros (`X-Frame-Options` ou `frame-ancestors`) vindos do domínio do painel.
5. Em **Permissões**, usar **Conferir no Telegram** em cada bot para preencher a presença.

Os canais do GuardaOi antigo não foram importados. Para ver o que entraria: `npm run db:import-guardaoi -- --only=canais`.

## Decisões pendentes

| Decisão | Proposta da auditoria |
|---|---|
| Cotas de divulgação (Elite 3, Lendas 6, Surreal 12 e 1 no canal): período, e se o saldo é único entre os grupos | 30 dias por ciclo pago, saldo único, cota do canal separada |
| Preço de cada plano e plano dos assinantes atuais | Manter os direitos atuais até definir |
| Parceiros sem VIP podem divulgar com `#div`, `#divulgacao` ou `#pub`? | Sem proposta |
| Votação VIP: duração do banimento e quem pode votar | 10 minutos de votação, três outros VIPs, só no grupo da ocorrência |
| Grupo VIP, tópico da votação, canal de notícias e equipe que aprova | Sem proposta |
| Falar em grupo fechado e ignorar o modo lento | Testar em um grupo piloto antes de prometer: o Telegram não tem essa isenção por pessoa |
