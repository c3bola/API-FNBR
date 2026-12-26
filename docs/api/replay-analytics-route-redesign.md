# Replay e Analytics

Este documento descreve as rotas e os limites de dados definidos em
`openapi/src/index.yaml` (projeto `openapi`). O OpenAPI é a fonte dos nomes, tipos,
parâmetros e respostas; o dicionário do parser é a fonte dos campos de entrada.

## Replay

### Arquivos e ingestão

* `GET /replay-files` lista hashes e estado de processamento, sem devolver os
  bytes do replay.
* `GET /replay-files/{sha256}` consulta o registro do arquivo pelo SHA-256
  hexadecimal em minúsculas.
* `GET /replay-files/{sha256}/processing-attempts` lista tentativas.
* `POST /replay-files/{sha256}/processing-attempts` recebe o snapshot do parser.
  O corpo exige `application_id`, `idempotency_key`, `analyzer_version` e
  `data`; o identificador da aplicação não é um ID de partida.

A mesma chave de idempotência e o mesmo digest retornam a tentativa existente;
um corpo diferente com a mesma chave resulta em conflito. Uma reanálise
intencional usa uma chave nova. O contrato distingue criação, repetição,
processamento em andamento e falha registrada.

### Partidas, participantes e observações

* `GET /matches`, `GET /matches/{match_id}` e
  `GET /matches/{match_id}/stats` consultam partidas e estatísticas do evento
  Stats. As últimas não são atribuídas a participantes.
* `GET /matches/{match_id}/players`, `GET
  /matches/{match_id}/players/{match_player_id}`,
  `GET /matches/{match_id}/players/{match_player_id}/stats` e
  `GET /matches/{match_id}/teams` retornam participantes, estatísticas
  individuais e agrupamentos de equipe limitados à partida.
* `GET /players`, `GET /players/{player_id}`,
  `GET /players/{player_id}/matches` e `GET /players/{player_id}/stats`
  consultam identidades globais explicitamente associadas a IDs de origem e
  seus registros por partida. Participantes anônimos continuam consultáveis
  no escopo da partida, mas não viram identidades globais.
* `GET /matches/{match_id}/event-eliminations` e
  `GET /matches/{match_id}/kill-feed` preservam as duas fontes de eliminação
  separadamente.
* As observações de mapa ficam em
  `GET /matches/{match_id}/map`,
  `GET /matches/{match_id}/map/poi-tags` e
  `GET /matches/{match_id}/map/safe-zones`. Tags não são nomes de POIs nem
  visitas de jogadores.
* `GET /matches/{match_id}/game-state-observations` lista estados observados.
  `GET /matches/{match_id}/players/{match_player_id}/movement` pagina amostras
  Full em intervalos limitados por cursor e tempo.
* Outras observações por partida: `GET /matches/{match_id}/vehicle-observations`,
  `/weapons`, `/equipped-items`, `/container-interactions`, `/dropped-items`,
  `/treasure-events`, `/prize-handler-grants` e `/processing-attempts`.
  Cada rota mantém o escopo da partida; snapshots de movimento com veículo não
  são sessões ou eventos de entrada/saída.

## Analytics

* `GET /analytics/overview` devolve métricas suportadas e a disponibilidade
  explícita de métricas não calculáveis.
* `GET /analytics/rankings` classifica identidades globais por uma métrica
  suportada.
* `GET /analytics/activity` lista observações recentes pela hora de recebimento
  do snapshot, não por um horário de evento inventado.
* `GET /analytics/players/{player_id}/summary`,
  `GET /analytics/players/{player_id}/history`,
  `GET /analytics/players/{player_id}/teammates` e
  `GET /analytics/players/{player_id}/treasures` são rotas públicas de perfil.
  O resumo inclui métricas por playlist, categoria e dia; o histórico é
  paginado. Companheiros são relacionados por `team_index` não nulo e identidade
  global resolvida, nunca por semelhança de nomes.
* O resumo e o histórico contam interações observadas, não aberturas
  confirmadas. Médias e recordes de contêiner consideram somente partidas em
  `Normal` ou `Full` cujo snapshot mais recente contenha
  `observations.containerInteractions` como array. Campos sem evidência
  permanecem `null`. Eliminações e assistências não são inferidas de
  estatísticas globais da partida.
* A rota de tesouros lista somente eventos do parser cujo `player_replay_id`
  coincide com o participante. `prize_id` e `source_container` permanecem
  valores originais; a classificação é `unclassified`, e nenhum escopo de
  equipe ou nome de recompensa é inferido. O tempo é relativo à partida.
* `GET /analytics/containers/summary`,
  `GET /analytics/treasures/summary`,
  `GET /analytics/prize-handler-grants/summary`,
  `GET /analytics/vehicles/observations` e
  `GET /analytics/safe-zones/summary` agregam somente as observações
  relacionais disponíveis.

Os filtros usam valores recebidos como `playlist` e `map_info`; datas usam
`from` inclusivo e `to` exclusivo. Não há filtro por temporada nem código
normalizado de mapa. `parse_mode` indica a cobertura do snapshot e aceita
`EventsOnly`, `Minimal`, `Normal` ou `Full`.

## Convenções e limites

As rotas administrativas e de escrita herdam `bearerAuth`. As rotas públicas
de leitura do perfil declaram `security: []` individualmente; isso não remove a
proteção global das demais operações. Identificadores internos são inteiros `int64`;
campos de resposta usam `snake_case`. O objeto `data` da ingestão mantém os
nomes do snapshot do parser conforme o dicionário. Listas usam `page`
(1-based), `page_size` (padrão 25, máximo 100) e `pagination`; a movimentação
usa cursor e limite de lote próprios. Respostas comuns usam
`{ "success": true, "data": ... }` e coleções paginadas acrescentam
`pagination`.

`gameSessionId` identifica a partida canônica quando presente; sem ele, o
contrato usa o hash do arquivo como identidade conservadora, sem presumir que
arquivos diferentes representam a mesma partida. O hash do arquivo,
`application_id` e ID interno da partida são conceitos distintos.

O contrato não transforma interações em aberturas confirmadas de baús, eventos
de tesouro em todos os tesouros coletados, nem concessões em tokens. Também
não infere POIs nomeados, visitas a POIs, inventário, trajetórias contínuas ou
eventos de embarque/desembarque. O ID de elemento de concessão é mencionado
pelo dicionário, mas sem tipo serializado documentado; por isso não é aceito
nem persistido. Campos de cosméticos e objetos de mapa sem tipos documentados
permanecem parcialmente cobertos, sem propriedades genéricas ou JSONB.

Essas limitações e o mapeamento campo a campo estão detalhados em
[`replay-data-mapping.md`](../database/replay-data-mapping.md) e
[`fortnite-replay-schema.md`](../database/fortnite-replay-schema.md).

## Perfil público e normalização de contêineres

O perfil usa `player_identity.id` e somente identidades globais não-bot com
Epic ID ou platform network ID. Não há avatar no schema atual. Os filtros
suportados são `from` inclusivo, `to` exclusivo, `playlist`, `map_info` e
`parse_mode`; o histórico, companheiros e tesouros também aceitam `page`,
`page_size` (máximo 100), e o histórico aceita `sort_order`.

Exemplos (substitua `17` por um `player_id` retornado na busca de jogadores):

```http
GET /api/v1/analytics/players/17/summary?from=2026-11-01T00:00:00Z&parse_mode=Normal
GET /api/v1/analytics/players/17/history?page=1&page_size=25&sort_order=desc
GET /api/v1/analytics/players/17/teammates?page=1&page_size=25
GET /api/v1/analytics/players/17/treasures?page=1&page_size=25
```

Uma resposta do resumo segue este formato (valores ilustrativos, não resultado
de consulta):

```json
{
  "success": true,
  "data": {
    "player_id": 17,
    "epic_id": "…",
    "display_name": "…",
    "matches_played": 10,
    "wins": null,
    "kills": null,
    "team_kills": null,
    "average_placement": null,
    "container_interactions_observed": 42,
    "classified_container_interactions": 40,
    "unclassified_container_interactions": 2,
    "ammo_boxes_observed": 5,
    "food_boxes_observed": 1,
    "other_containers_observed": 0,
    "destroyed_containers_observed": 3,
    "treasure_events_observed": 2,
    "average_interactions_per_covered_match": 4.2,
    "average_chests_per_covered_match": 3.8,
    "record_interactions_in_match": 7,
    "record_chests_in_match": 6,
    "matches_with_container_coverage": 10,
    "first_match_at": "2026-11-02T18:43:36.488Z",
    "last_match_at": "2026-11-17T07:45:49.000Z",
    "container_categories": [],
    "playlists": [],
    "daily_history": []
  }
}
```

As categorias estão mapeadas por classe exata, removendo apenas o sufixo de
ator observado no formato `_` + 16 dígitos hexadecimais + `_` + índice. Os
labels originais permanecem intactos:

| Categoria | Classes exatas observadas |
|---|---|
| `standard_chest` | `AlwaysSpawn_NormalChest_C`, `Tiered_Chest_Athena_C` |
| `buried_chest` | `B_Athena_BuriedChest_Chest_C` |
| `rare_chest` | `AlwaysSpawn_RareChest_C` |
| `relic_chest` | `B_TieredChest_Relics_C`, `B_Delilah_TieredChest_Relics_Variant1_C`, `B_Delilah_TieredChest_Relics_Variant2_C` |
| `spirit_chest` | `B_SpritePosters_Booty_Chest_C`, `B_SpritePosters_Booty_Chest_Variant1_C` |
| `ammo_box` | `Tiered_Ammo_Athena_C` |
| `food_box` | `FoodBox_Produce_Athena_C` |
| `loot_cannon` | `BGA_LootCannon_StandardChest_Pirate_C` |
| `unclassified` | `Tiered_Chest_5_Child_C`, `Barrel_FishingRod_Container_Athena_C`, labels sem regra comprovada ou ausentes |

O relatório do aplicativo mostra as categorias, mas a implementação de
`ChestKinds.Classify` não está no workspace. Por isso, a classe `Tiered_Chest_5_Child_C`
e o barril de pesca não recebem uma subcategoria presumida; labels futuros ou
desconhecidos também ficam em `unclassified`. `other_container` permanece
disponível no schema, mas não recebe classes sem evidência suficiente. Uma
interação observada não prova abertura; `destroyed=true` é contabilizado à
parte.

## Conferência da classificação

A categoria é gravada na ingestão; a coluna faz parte de `database/fortnite_replay.sql`.

SQLs para conferir o resultado:

```sql
SELECT container_category, interaction_kind, COUNT(*) AS interactions
FROM fortnite_replay.container_interaction
GROUP BY container_category, interaction_kind
ORDER BY container_category NULLS FIRST, interaction_kind NULLS FIRST;

SELECT id, container_label
FROM fortnite_replay.container_interaction
WHERE container_category = 'unclassified'
ORDER BY id
LIMIT 100;
```

Verificações locais sem banco real:

```powershell
Set-Location source
npm run generate:api
.\node_modules\.bin\tsc.cmd --noEmit
.\node_modules\.bin\tsc.cmd
node --test test/container-classifier.test.cjs test/player-analytics.test.cjs
```

Compare os agrupamentos de classes e as séries temporais com o relatório local
somente quando as definições de cobertura e atribuição coincidirem. O relatório
inclui interações do usuário e da equipe conforme configurações locais; a API
atribui cada observação apenas ao `searching_player_replay_id` explicitamente
relacionado e não converte os totais do relatório em aberturas confirmadas.
