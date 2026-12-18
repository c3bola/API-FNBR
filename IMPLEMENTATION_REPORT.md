# Relatório de implementação — migração FortMe

**Data:** 30/11/2026  
**Status:** histórico. Descreve a etapa de 30/11/2026; as pendências listadas abaixo foram concluídas depois, exceto a importação dos dados legados e a
validação com o Telegram real. As migrations e o `npm run migrate` citados aqui foram removidos: o banco é criado do zero por `npm run db:reset`. O estado atual está em `docs/legacy-bots-map.md` e `docs/fortme-api-integration.md`.

## Entregas desta etapa

- Conectado `/agradecer` a uma sessão persistida de 30 minutos, com seleção por
  categoria/variante, validação do autor do callback e finalização transacional
  do histórico de ajuda e da coleção.
- Implementados callbacks de lista, galeria e sprites para alternar coleção e
  dominação. Os callbacks aceitam os formatos sem ID de usuário emitidos pelo
  legado, mas sempre aplicam as mudanças à identidade do ator resolvida pela
  API. Também foram conectados os toggles de ajuda, DM e menção do perfil.
- Corrigidos defaults para ajudantes sem configuração explícita e a atualização
  parcial de configurações. Mutação de coleção/dominação usa transação e lock
  por usuário/variante.
- Implementado `/addcapa` para persistir uma foto pessoal como capa padrão,
  desde que o Gateway envie `telegramPhotoFileId`.
- Incluídos no OpenAPI principal os quatro endpoints FortMe e os schemas
  correspondentes. O contrato de contexto agora inclui
  `repliedUserIsBot` e `telegramPhotoFileId`.
- Criado `npm run migrate`: executor serializado, migration por transação,
  histórico em `public.api_schema_migration` e verificação SHA-256 para impedir
  alteração silenciosa de migrations já aplicadas.
- Atualizada a documentação de integração e este relatório.

## Funcionalidades ainda pendentes

- **Importação de dados legados:** não foi criada nem executada. O dump legado
  contém dados e mais de 50 tabelas; a correspondência de identidades,
  comunidades, coleções/temporadas, conteúdo, votos, assinaturas, duelos e
  histórico precisa de mapeamento e reconciliação próprios.
- **Execução de migrations:** o runner foi criado, mas não foi executado. Ele
  espera que o esquema FNBR base e as tabelas requeridas já existam. Não houve
  alteração do banco nesta etapa.
- **Mosaicos:** não há gerador/worker de imagem FortMe. O callback informa
  explicitamente que a geração não está configurada, em vez de afirmar sucesso.
- **Administração:** comandos, permissões e operações administrativas do
  legado ainda não foram portados para serviços/rotas OpenAPI.
- **Ajuda e rankings:** `/ajuda` localiza e lista colecionadores elegíveis, mas
  ainda não persiste/entrega um pedido aos ajudantes. Rankings históricos de
  skins e outros modos além dos que têm fonte atual não foram portados.
- **Jobs assíncronos:** os endpoints de correlação/resultado não substituem o
  produtor, worker, recuperação e entrega/retry. Esses componentes permanecem
  pendentes.
- **Gateway Telegram:** o contrato atual não representa editar/apagar mensagens
  existentes nem `answerCallbackQuery`. O Gateway também precisa enviar
  `repliedUserId`, `repliedUserIsBot`, `repliedMessageId` e
  `telegramPhotoFileId` quando aplicável. Fechar um painel hoje devolve uma
  confirmação textual, mas não apaga a mensagem original.
- **Capas:** o fluxo atual grava apenas uma capa pessoal padrão. Upload por
  resposta, capas globais/administrativas, regras de assinatura e utilização
  da capa em mosaicos/perfis ainda dependem de implementação e contexto
  adicional.
- **Ponta a ponta:** requer banco configurado, migrations aplicadas e
  integração validada com o Gateway e dados reais.

## Migrations disponíveis

O runner aplica, em ordem lexical, SQL de `source/database/migrations/`.
Migrations são imutáveis depois de registradas; uma divergência de checksum
interrompe a execução. O runner não importa automaticamente o dump legado e
não é executado no startup da API.

## Validação

- `Set-Location source; npm run build` — passou; inclui geração OpenAPI, lint do
  contrato principal e compilação TypeScript.
- `Set-Location source; npm run generate:fortme` — passou.
- `Set-Location source; node --check database/run-migrations.cjs` — passou.
- Nenhum teste foi criado ou executado nesta etapa, conforme solicitado.
- O lint ESLint isolado não pôde ser validado: o pacote não está disponível na
  instalação e o `npx` resolveu ESLint 10, incompatível com a configuração
  legada sem `eslint.config.*`.

O conteúdo em `source/src/reference/` foi mantido intacto. Nenhum arquivo
`.env` foi aberto e nenhum dado de referência foi importado.
