# Codex Invoker

Codex Invoker is a local, single-worker execution service for applying approved Decisions to
canonical Git repositories. It is intentionally separate from Nest and codex-home.

See [SPEC.md](./SPEC.md) for the accepted v0.2 contract.

## Development

```bash
pnpm install
cp config/projects.example.json config/projects.json
pnpm migrate
pnpm dev:api
pnpm dev:worker
```

The API defaults to `127.0.0.1:8787`. Do not expose it publicly in Milestone 1.

## Verification

```bash
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
```

All integration tests use temporary local Git repositories. No real project is registered by
default.
