# Integração Mercado Pago (Recebimento PIX) — Summary, Guia Externo e Commits

## 1. Summary

Foi implementada a integração de **recebimento de PIX via Mercado Pago** reutilizando a arquitetura existente do ecossistema FNBR (`API-FNBR`, `bot_gateway` e `fn_admin_panel`):

> O cadastro prévio abaixo foi substituído pelo ID do comprovante: veja "Primeiro pagamento" mais adiante.

- **Cadastro prévio pelo `SorteioFnbrBot` (`/cadastro` e atalho no `/pix`)**:
  - Fluxo guiado no privado do bot solicitando **Nome completo (como na conta bancária)**, **CPF** (validado com dígitos verificadores) e **E-mail** (opcional, útil para desempate).
  - Tela de **confirmação** exibindo os dados antes de gravar (`Nome`, `CPF` mascarado como `***.000.000-**` e `E-mail`).
  - Por segurança/LGPD, o CPF completo **não** é armazenado em texto puro: salvamos `cpf_masked` (`***.XXX.XXX-**`), os **6 dígitos centrais** (`cpf_middle_6`, expostos pelo Banco Central/Mercado Pago) e um hash `SHA-256` com segredo (`cpf_hash`). Sem `MERCADO_PAGO_CPF_HASH_SALT`, o cadastro fica indisponível: um hash de CPF sem segredo é revertido em minutos. O CPF que vem do Mercado Pago também é mascarado antes de ser gravado.
- **Webhook exclusivo para recebimento de PIX (`POST /api/v1/webhooks/mercado-pago`)**:
  - Valida assinatura `HMAC-SHA256` do Mercado Pago (`x-signature` + `x-request-id` + `data.id`). Sem `MERCADO_PAGO_WEBHOOK_SECRET`, o webhook responde 503 e nada é processado.
  - Filtra exclusivamente eventos `payment`, consulta `GET /v1/payments/{id}` na API do Mercado Pago e processa **apenas recebimentos de PIX aprovados** (`status === 'approved'`, método/ponto de interação PIX, valor positivo, sem transferências de saída).
  - Idempotência garantida pelo `mp_payment_id` único no banco de dados.
- **Cruzamento com a base e alerta no grupo de atendimento**:
  - Cruza CPF completo (`cpf_hash`), CPF mascarado (`cpf_middle_6` + compatibilidade de nome/e-mail), e-mail exato e nome completo único.
  - Quando o usuário é identificado, envia imediatamente o alerta no grupo de atendimento (`ticket:adms` via `GuardaOiBot`):
    > `Integração com Mercado Pago iniciada pelo usuário: <Nome no Telegram>, <Nome que veio no webhook>`
  - Quando não há correspondência ou há ambiguidade, registra o PIX com `plan_pending = TRUE` e avisa a equipe no grupo de atendimento.
- **Cálculo de planos e escolha no privado (`SorteioFnbrBot`)**:
  - Calcula quais planos ativos em `economy.tb_club_plan` + `tb_club_plan_version` se encaixam no valor pago (`valor >= monthly_price`), limitando a **no máximo 4 planos** (enviados em mensagens individuais com a descrição e benefícios de cada plano).
  - Para cada plano, calcula até **3 opções de meses** (sempre incluindo o máximo de meses coberto pelo valor) + o botão **`Falar com adm`** — totalizando **no máximo 4 opções** por plano.
- **Registro automático vs. Falar com ADM**:
  - **Ao escolher um plano/meses**: registra o pagamento em `economy.tb_subscription` e `economy.tb_subscription_transaction` com a flag **`is_automatic = TRUE`**, atualiza `economy.tb_mp_pix_payment` para `confirmed`, sincroniza o título VIP no Telegram (`syncClubMember`) e grava log em `subscription`.
  - **Ao tocar em `Falar com adm`**: marca o pagamento com a flag **`plan_pending = TRUE` (`A definir plano`)**, abre um ticket no processo de atendimento existente (`GuardaOiBot`, tipo `adms`), publica no grupo de atendimento com os botões de link/encerramento, notifica o usuário no privado do bot de atendimento e entrega o link direto para continuar o atendimento.
- **Aviso à pessoa** (`core/telegram/clubNotice.ts` no gateway): igual para o Pix automático, o `/sub` e o registro ou vínculo no painel. Traz plano, validade, dias restantes, benefícios e o link do Clubinho (convite de uma entrada, válido por 7 dias, para quem ainda não está no grupo). Quem nunca abriu o bot não recebe, e o log de assinaturas informa a equipe.
- **Painel Administrativo (`fn_admin_panel`)**:
  - Exibe nova seção **Pagamentos PIX (Mercado Pago)** em **Clubinho VIP** com status e badges **`Automático`** e **`A definir plano`**, além da badge **`Automático`** no histórico de pagamentos do membro.

- **Avisos, devoluções e conferência manual**:
  - Um aviso que o gateway não entregou é repetido a cada minuto (até 30 tentativas), e um webhook repetido não avisa duas vezes.
  - Devolução ou contestação muda o pagamento para `refunded` e avisa a equipe. A assinatura **não** é cancelada sozinha.
  - Um CPF que não bate com nenhum cadastro nunca é identificado só por nome ou e-mail. Quem se cadastra depois de pagar recebe o pagamento se o CPF e o nome (ou e-mail) baterem.
  - Em **Clubinho VIP**, a equipe usa **Registrar** (o valor é sempre o recebido) ou **Ignorar** nos pagamentos que o bot não resolveu.

---

## 2. Dados confirmados do Webhook e da API do Mercado Pago

1. **Payload do Webhook (`POST`)**: o Mercado Pago envia uma notificação leve contendo apenas o `type: "payment"`, `action: "payment.created"` / `"payment.updated"` e `data.id` (ID numérico do pagamento). Os dados do pagador **não** vêm no corpo do webhook.
2. **Consulta `GET https://api.mercadopago.com/v1/payments/{id}`**:
   - **Nome e sobrenome**: presentes em `payer.first_name` + `payer.last_name` e/ou `point_of_interaction.transaction_data.bank_info.payer.account_holder_name` / `long_name`.
   - **CPF**: presente em `payer.identification.number` e/ou `bank_info.payer.identification.number`. Por normas do Banco Central e LGPD, em recebimentos PIX costuma vir **mascarado** no formato `***.000.000-**` (expondo os 6 dígitos centrais) ou completo em alguns fluxos.
   - **E-mail**: presente em `payer.email` (ou `bank_info.payer.email`). Pode vir completo (especialmente quando pago via conta Mercado Pago), mascarado (`******@***.**`) ou nulo em transferências PIX de bancos externos. Por isso o cadastro no bot solicita Nome e CPF como obrigatórios e E-mail como opcional (com botão *Pular*).

---

## 3. Arquivos criados e alterados

### `API-FNBR`
- `src/database/migrations/008_integracao_mercado_pago.sql` — cria `economy.tb_mp_payer_profile`, `economy.tb_mp_pix_payment`, adiciona `is_automatic`, `plan_pending` e `mp_payment_id` em `economy.tb_subscription_transaction`, e cadastra o comando `/cadastro` no `SorteioFnbrBot`.
- `src/src/modules/mercado-pago/mercado-pago.utils.ts` — validação HMAC-SHA256, validação/mascaramento/hash de CPF, filtro de recebimento PIX, extração de pagador, cruzamento de dados e cálculo dos planos/opções.
- `src/src/modules/mercado-pago/mercado-pago.client.ts` — cliente HTTP para `GET /v1/payments/{id}`.
- `src/src/modules/mercado-pago/mercado-pago.service.ts` — regras de cadastro prévio, processamento do webhook, escolha automática de plano, abertura de ticket com flag `plan_pending` e listagem para o painel.
- `src/src/modules/mercado-pago/mercado-pago.routes.ts` — endpoint público `POST /api/v1/webhooks/mercado-pago`.
- `src/src/modules/vips/vips.service.ts` e `vips.routes.ts` — suporte às flags `isAutomatic`, `planPending`, `mpPaymentId`, transação compartilhada e rota `GET /api/v1/vips/mp-payments`.
- `src/src/modules/bot-runtime/bot-runtime.routes.ts` — rotas `/bot-runtime/:botId/mercado-pago/*`.
- `src/src/apifnbr.ts` — registro de `/api/v1/webhooks`.
- `openapi-fnbr/src/domains/{vips,bot-runtime,all-paths,all-schemas}` — contrato OpenAPI atualizado e empacotado.
- `src/test/mercado-pago.test.cjs` — testes unitários da assinatura, CPF, filtro PIX, matching e cálculo de planos.

### `bot_gateway`
- `src/bots/sorteio/mp.registration.ts` — comando `/cadastro`, fluxo interativo no privado com confirmação antes de salvar e gestão do cadastro.
- `src/bots/sorteio/mp.payments.ts` — alerta no grupo de atendimento, envio das mensagens com até 4 planos (até 4 botões por plano), confirmação automática e botão `Falar com adm` integrado ao atendimento do `GuardaOiBot`.
- `src/bots/sorteio/club.commands.ts` — atalho `/cadastro` e botão inline no `/pix`.
- `src/bots/sorteio/sorteio.entry.ts` — registro do comando, botões e captura de texto do cadastro no privado.
- `src/bots/guardaoi/support.ts` — exportação de `announceTicket` (com bloco extra para dados do PIX) e `supportDestinations`.
- `src/core/internalRoutes.ts` — rotas internas `/internal/mercado-pago/notify` e `/internal/mercado-pago/unmatched`.
- `src/core/api/runtime.ts` e `src/core/api/types.ts` — métodos e tipos do runtime para Mercado Pago.

### `fn_admin_panel`
- `src/app/features/community/vip/vip-list/vip-list.ts` e `vip-list.html` — seção **Pagamentos PIX (Mercado Pago)** com badges `Automático` e `A definir plano` e selos no histórico de pagamentos.
- `src/app/core/api/generated/*` — cliente OpenAPI regerado (gitignored).

---

## 4. Configurações externas no Mercado Pago (MCP Server indisponível nesta sessão)

> **Nota sobre o MCP Server do Mercado Pago no VSCode:** o servidor MCP configurado localmente no VSCode não ficou exposto como ferramenta nesta sessão do agente. Por isso, todo o fluxo de código, banco, contrato e testes foi implementado diretamente no projeto, e os passos externos na conta do Mercado Pago estão descritos abaixo.

### Passo 1 — Aplicar a migration no PostgreSQL
Em `API-FNBR/src/`:
```bash
npm run db:migrate -- --confirm=<NOME_DO_BANCO>
```
Isso cria as tabelas `economy.tb_mp_payer_profile` e `economy.tb_mp_pix_payment`, adiciona as flags em `economy.tb_subscription_transaction` e registra o comando `/cadastro` no `SorteioFnbrBot`.

### Passo 2 — Criar/abrir a aplicação no Mercado Pago Developers
1. Acesse [https://www.mercadopago.com.br/developers/panel/app](https://www.mercadopago.com.br/developers/panel/app) logado na **conta Mercado Pago que recebe os PIX do Clubinho**.
2. Crie uma aplicação (ou abra a existente), escolhendo **Pagamentos online** / **Checkout Transparente** (ou API de Pagamentos).
3. No menu lateral, vá em **Credenciais de produção**:
   - Copie o **Access Token de produção** (`APP_USR-<números>-<data>-<hex>-<user id>`) -> será `MERCADO_PAGO_ACCESS_TOKEN`. **Não** confunda com a **Public Key** (`APP_USR-<uuid>`, 44 caracteres): com ela a consulta do pagamento recebe 401 e o webhook responde erro. A API recusa a Public Key com uma mensagem explícita no log.
   - Opcionalmente, anote o **User ID / Collector ID** numérico da conta (aparece na URL/perfil de credenciais ou no campo `collector_id` dos pagamentos) -> será `MERCADO_PAGO_COLLECTOR_ID` (vazio, a API usa o número no fim do Access Token; só recebimentos nessa conta são processados).

### Passo 3 — Configurar o Webhook no Mercado Pago
1. No menu lateral da aplicação, acesse **Webhooks > Configurar notificações** (aba **Modo produção**).
2. Em **URL de produção**, informe a URL pública HTTPS da `API-FNBR`:
   ```text
   https://<SEU_DOMINIO_DA_API>/api/v1/webhooks/mercado-pago
   ```
3. Em **Eventos recomendados / Tópicos**, marque **apenas**:
   - `Pagamentos` (`payment`)
4. Clique em **Salvar**.
5. Copie a **Assinatura secreta** (Webhook Secret) exibida nessa tela -> será `MERCADO_PAGO_WEBHOOK_SECRET`.

### Passo 4 — Configurar variáveis de ambiente na `API-FNBR`
Adicione no arquivo `.env` da `API-FNBR` (em `API-FNBR/src/.env`):
```env
# Mercado Pago (Recebimento PIX automático)
MERCADO_PAGO_ACCESS_TOKEN=APP_USR-...
MERCADO_PAGO_WEBHOOK_SECRET=...
# Opcional: collector_id da conta. Vazio, vem do fim do Access Token
MERCADO_PAGO_COLLECTOR_ID=
# Obrigatório: segredo do hash do CPF. Gere um valor aleatório longo e não altere depois de haver cadastros
MERCADO_PAGO_CPF_HASH_SALT=troque-por-um-segredo-fixo
```
> **Importante:** garanta também que `GATEWAY_URL` e `GATEWAY_SECRET` estejam configurados na `API-FNBR`, que os preços dos planos (`Simples`, `Elite`, `Lendas`, `Surreal`) estejam preenchidos no painel em **Clubinho VIP → Planos**, e que o canal `ticket:adms` esteja configurado no `GuardaOiBot` (grupo de atendimento).

### Passo 5 — Reiniciar serviços e validar ponta a ponta
1. Recompile e reinicie `API-FNBR`, `bot_gateway` e `fn_admin_panel`.
2. No Telegram, abra o privado do `@SorteioFnbrBot` e execute `/cadastro` (informe Nome completo, CPF e E-mail e confirme).
3. Envie um PIX de teste (ex.: valor equivalente a 1 ou mais meses do plano Simples) para a chave PIX da conta Mercado Pago configurada.
4. Verifique:
   - Alerta imediato no grupo de atendimento (`Integração com Mercado Pago iniciada pelo usuário: ...`).
   - Mensagem(ns) privada(s) no `@SorteioFnbrBot` com as opções de planos que se encaixam e `[Falar com adm]`.
   - Testar escolha de plano (confirmação automática + flag `Automático` no painel) e testar `Falar com adm` (abertura do ticket no `@GuardaOiBot` + flag `A definir plano` no painel).

### "Simular notificação" no painel do Mercado Pago
A simulação manda `live_mode: false` e um `data.id` que não existe (`123456`). A API confere a assinatura e responde **200** com `reason: test_notification`, sem consultar o pagamento. Se a simulação falhar:
- **401**: `MERCADO_PAGO_WEBHOOK_SECRET` diferente da assinatura secreta da tela de Webhooks.
- **503**: falta um segredo, ou o Access Token é a Public Key ou foi recusado. A mensagem do erro diz qual.
- **502 vindo do proxy** (página do nginx, não JSON): a API não está rodando ou o proxy aponta para a porta errada.

Um pagamento real que não existe mais na conta também recebe 200 (`payment_not_found`), para o Mercado Pago não repetir o aviso por dias.

### Pix enviado direto para a chave (verificado em 25/12/2026)
Um Pix de outro banco para a chave da conta aparece na API de pagamentos (`PSP_TRANSFER` / `INTER_PSP`), mas:
- **Não gerou webhook**, mesmo com a URL e o tópico `payment` configurados desde 21/12. Por isso a API confere a conta a cada minuto (`syncRecentPayments`, `GET /v1/payments/search`, últimos 3 dias), com ou sem webhook. Os dois caminhos usam o mesmo `mp_payment_id` único e não duplicam. `MERCADO_PAGO_POLL=0` desliga a conferência: use em máquinas de desenvolvimento que tenham o token de produção.
- **Não identifica quem pagou.** O e-mail vem `XXXXXXXXXXX`, o documento é um CNPJ genérico igual em todos os pagamentos e `long_name` é o nome do banco. O `/cadastro` não consegue cruzar esses pagamentos: eles entram como **Não identificado**, com o banco de origem e o ID do Pix (E2E), que é o mesmo do comprovante, e a equipe registra no painel.

### Contas vinculadas (migração 020)
O que identifica a origem de um Pix de outro banco é a **conta** (banco, agência e número) e, entre contas do Mercado Pago, o id do pagador. Ela é guardada em `economy.tb_mp_payer_account` só como hash com segredo (`MERCADO_PAGO_CPF_HASH_SALT`) e últimos 4 dígitos.
- Cada conta é de uma pessoa; uma pessoa pode ter várias. A conta vale mais do que a comparação com o `/cadastro`.
- É vinculada quando a equipe registra o Pix no painel com a opção ligada, ou quando a própria pessoa confirma um pagamento reconhecido pelo cadastro.
- Reconhecido o dono, ele recebe as opções de plano no privado: a assinatura só é criada quando ele escolhe.
- Transferir a conta leva os recebimentos em aberto (30 dias) para a nova pessoa. O que já virou assinatura não muda.

### Primeiro pagamento: ID do comprovante (verificado em 29/12/2026)
> Desde 31/12/2026 o bot tem um só comando para depois do pagamento, o `/paguei`: aceita o ID da transação ou a foto do comprovante. `/cadastro` e `/comprovante` são apelidos dele (migração `065`).

O `/cadastro` de nome e CPF não reconhecia ninguém: entre contas do Mercado Pago o CPF também vem genérico (`99999999999`), e nenhum dos 100 Pix de transferência dos últimos 330 dias trouxe o nome. Ele saiu dos sites e do bot; quem o fez ainda pode apagar os dados.
- **O que se pede é só o ID da transação** (E2E, 32 caracteres começando com `E`), no site ou colado no privado do bot. `claimByPixId` procura o recebimento, conferindo a conta na hora se ele ainda não chegou. Num Pix de outro banco o Mercado Pago grava o ID com `PIX` na frente.
- Vale uma vez, só para Pix sem dono dos últimos 30 dias, com 10 tentativas por hora. Ao escolher o plano, a conta fica vinculada e os próximos são reconhecidos sozinhos. Com um pedido de upgrade no mesmo valor, o upgrade já é confirmado.
- **Valor preenchido sem tarifa:** `pix-code.ts` monta o "copia e cola" de cada plano e período a partir da chave. É um Pix comum, sem cobrança no Mercado Pago: os testes de R$ 0,01 entraram inteiros. O identificador (`txid`) do código **não volta** na API, nem no Pix entre contas nem no de outro banco, e por isso não serve para reconhecer quem pagou.

Para dispensar também o ID, seria preciso gerar a cobrança (`POST /v1/payments` com `external_reference`), que tem tarifa.

### Servidor MCP do Mercado Pago (opcional, só para desenvolvimento)
O endereço é `https://mcp.mercadopago.com/mcp`, com login pelo navegador. `https://mercadopago.com` é o site e não responde como servidor MCP.

---

## 5. Sugestões de Commit (por repositório)

### `API-FNBR`
```text
feat: add Mercado Pago PIX webhook, payer registration and automatic subscription flow

- Add migration 008 creating economy.tb_mp_payer_profile, economy.tb_mp_pix_payment, transaction flags (is_automatic, plan_pending, mp_payment_id) and /cadastro command
- Implement POST /api/v1/webhooks/mercado-pago with HMAC-SHA256 verification, incoming PIX filtering, payer matching and dynamic plan calculation (up to 4 plans, 4 options each)
- Add bot-runtime endpoints for pre-registration, automatic plan choice and admin ticket handoff (plan_pending)
- Add GET /api/v1/vips/mp-payments and update OpenAPI specification and unit tests
```

### `bot_gateway`
```text
feat: add Mercado Pago PIX pre-registration and interactive plan choice in SorteioFnbrBot

- Add /cadastro flow with confirmation step and /pix shortcut in SorteioFnbrBot
- Add internal routes /internal/mercado-pago/notify and /internal/mercado-pago/unmatched
- Send support group alert on matched PIX payments and present up to 4 fitting plans in DM
- Handle automatic subscription confirmation and "Falar com adm" ticket handoff via GuardaOiBot
```

### `fn_admin_panel`
```text
feat: display Mercado Pago PIX payments and automatic/pending-plan flags in VIP page

- Regenerate OpenAPI client with MercadoPagoPixPayment and transaction flags
- Show Mercado Pago PIX payments list and "Automático" / "A definir plano" badges in Clubinho VIP
```
