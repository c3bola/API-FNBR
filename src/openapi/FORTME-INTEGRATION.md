# FortMe OpenAPI integration

The FortMe contract lives in `openapi/v1/openapi/domains/fortme` and is
referenced by the main OpenAPI aggregators (`domains/all-paths.yaml` and
`domains/all-schemas.yaml`). `scripts/fortme-openapi.yaml` remains the isolated
input for generating the FortMe Nest module.

Regenerate FortMe artifacts from `source/` with:

```powershell
npm run generate:fortme
```

Validate the published root document with:

```powershell
npm run openapi:lint
```

The FortMe routes use the bearer service token middleware rather than the
administrative JWT middleware. The shared OpenAPI security scheme documents the
bearer header; configure the same `FNBR_API_TOKEN` on the API and gateway.

The gateway must supply reply-author metadata for reply-based workflows and
`telegramPhotoFileId` when `/addcapa` receives a Telegram photo. The response
schema describes messages and inline keyboards, but does not yet describe
editing/deleting an existing message or answering a Telegram callback query.
Mosaic generation and the asynchronous job producer/worker are not implemented.

Schema generation does not change the database or import legacy data.
See `docs/fortme-api-integration.md` and the root `IMPLEMENTATION_REPORT.md` for
the current behavior and remaining migration work.
