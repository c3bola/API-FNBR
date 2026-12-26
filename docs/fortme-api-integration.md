# FortMe API integration status

## Contract and routes

The FortMe domain is included in the main OpenAPI aggregator and is also used
as the input for the generated FortMe Nest module. The HTTP routes are:

- `POST /api/v1/fortme/commands/{command}`
- `POST /api/v1/fortme/callbacks`
- `POST /api/v1/fortme/internal/jobs/{jobId}/temporary-message`
- `POST /api/v1/fortme/internal/jobs/{jobId}/delivery-result`

FortMe routes use the service-token middleware configured through
`FNBR_API_TOKEN`; the gateway must send the matching bearer token. Regenerate
the models with `npm run generate:api` after building the contract in the
`openapi-fnbr` project (`npm run build`), which also validates it.

The Telegram context carries the actor, chat, callback data, replied-message
author and bot flag, and optional `telegramPhotoFileId`. The gateway must
populate `repliedUserId`, `repliedUserIsBot`, and `repliedMessageId` for reply
flows, and pass a photo's Telegram file ID for `/addcapa`.

## Implemented command and callback areas

- Collection/catalog commands, profile/statistics, helper search, daily
  activity, the elemental ranking, garden, cover saving, skin requests/votes,
  and X1 challenge/ranking operations are backed by FortMe services and
  repositories.
- `/agradecer` now stores a 30-minute selection session. Category/variant
  callbacks are restricted to the initiating Telegram user; finalization
  persists help history and newly collected variants in one transaction.
- Collection list, gallery, and sprite callbacks support collection and
  domination toggles. Profile buttons toggle help, DM, and group-mention
  preferences.
- `/addcapa` saves a user Telegram photo file ID as their active default cover.
- `/ajuda` stores the request and notifies eligible collectors, respecting their DM and mention preferences.

Each reply tells the gateway whether to send, edit or delete a message and how to answer the button.

## Database

The base files in `src/database/` already include the FortMe tables; `npm run db:reset` recreates everything from them. Users and groups are
registered on first contact. The legacy SQL dump is not imported: that still needs an explicit mapping and reconciliation of identities,
collections, seasons, votes, subscriptions and duels.

## Remaining work

- Import the legacy dump and reconcile identities, collections and history.
- Validate the integration with real Telegram groups on the production server.

Image generation is described in the [image worker README](../image-worker/README.md), and the legacy commands and rules in the
[legacy bots map](legacy-bots-map.md).
