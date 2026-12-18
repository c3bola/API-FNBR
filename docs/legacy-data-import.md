# Importação dos dados legados

`src/database/import-legacy.cjs` leva os dados dos dois bancos MySQL (`fnbr_community` e `fnbr_sorteios`)
para a estrutura atual. Em uma única transação, ele:

1. guarda os tokens reais de `bot_engine.tb_bot`;
2. apaga e recria `iam`, `community`, `bot_engine`, `economy`, `gamification` e `cosmetics` (e apaga a cópia antiga `fnbr_community2`);
3. devolve os tokens e importa os dumps.

O schema `fortnite_replay` não é tocado. Se algo falhar, o banco fica como estava. O script pode ser repetido,
mas **tudo o que foi cadastrado pelo painel ou pelos bots novos desde a última execução é apagado**.

## Passo a passo da virada

1. Faça um backup do PostgreSQL (`pg_dump -Fc`).
2. Pare os bots antigos, para nenhum dado novo ficar de fora, e também a API, o gateway e o image-worker.
3. Exporte os dois bancos **com utf8mb4**. O padrão do MySQL Workbench troca os emojis por `?`:
   ```bash
   mysqldump --default-character-set=utf8mb4 --single-transaction fnbr_community --result-file=Dump20261217-fnbrcommunity.sql
   mysqldump --default-character-set=utf8mb4 --single-transaction fnbr_sorteios --result-file=Dump20261217-sorteios.sql
   ```
4. Copie do servidor do FortMe antigo a pasta de imagens que contém `elementais/`.
5. Em `fnbr-api/src`, com o `.env` apontando para o banco de destino:
   ```bash
   npm run build
   npm run db:import-legacy -- --dry-run --community=<arquivo> --giveaways=<arquivo> --images=<pasta>
   npm run db:import-legacy -- --confirm=<banco> --community=<arquivo> --giveaways=<arquivo> --images=<pasta>
   ```
   Sem `--community` e `--giveaways`, valem os dumps mais recentes de `legacy/`. Sem `--images`, usa `legacy/sprite_original` se existir (buscando pelo arquivo salvo ou por `<slug>_<categoria>.png`). A chave PIX padrão é `c3bolete@gmail.com` (`--pix-key` para alterar). Com `--images`, execute no servidor da API: os arquivos vão para `UPLOADS_DIR`.
6. Cadastre os tokens que faltarem, a chave PIX, os canais de log e o restante da configuração dos grupos.
7. Ligue os serviços e envie `/sincronizarsub` ao bot de sorteios, para conferir os títulos do Clubinho.

## Regras

| Dado | Regra |
|---|---|
| Usuários | Os dois bancos são unidos pelo ID do Telegram, com o papel `Membro`. Administradores antigos viram administradores **do bot** (`tb_bot_admin`), sem acesso ao painel |
| Grupos | União das três tabelas antigas. Conversas privadas registradas como grupo ficam de fora |
| Membros | Não havia lista: entra quem usou um comando, votou, duelou, ajudou, participou de sorteio ou tem assinatura ativa |
| Coleção | `fk_id_season = 0` vai apenas para a primeira temporada (`C7T3`), sem duplicar nas temporadas seguintes |
| Temporadas | As encerradas ficam com tudo visível. Na atual, categorias ativas e `Dourado` ficam visíveis |
| Raridade | Era da variação e passou a ser do elemental: vale a do Básico ou, sem ela, a menor |
| Duelos | Os concluídos são `finished`; abandonados e em aberto são `cancelled`, com o vencedor por W.O. quando havia |
| Assinaturas | Renovações contínuas viram uma assinatura com vários pagamentos. As vencidas entram como já encerradas, sem novo aviso |
| Sorteios | Numerados em ordem cronológica. Data digitada anterior à criação é trocada pelo dia da apuração |

Ficam de fora: `tb_fortme_user_stats` e `total_commands_used` (somatórios que o modelo novo calcula de outra forma) e as
imagens de coleção em cache. Uma tabela com dados que o script não conheça aparece nos avisos com `ATENÇÃO`.

## Baús dos replays

Replays processados antes da coluna `container_category` têm interações sem classificação, que o analytics conta como
não classificadas. Para preenchê-las, depois de `npm run build`:

```bash
node database/backfill-container-categories.cjs           # simula
node database/backfill-container-categories.cjs --apply   # grava
```
