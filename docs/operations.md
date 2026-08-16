# Operations

## Current implementation boundary

The source repository may be developed as the interactive user, but production activation must
run under a dedicated `codex-invoker` Linux principal. Do not reuse the Nest or codex-home
principal, service units, state directories, Git credentials, or hostname.

The API and worker are separate processes. The API is forced to `127.0.0.1:8787` and the
provided systemd unit additionally denies non-loopback IP traffic. Do not add a Cloudflare route
until authenticated ingress, replay protection, and rate limiting are implemented.

## Production principal gate

Creating the OS principal, transferring a reviewed release, logging Codex in, and provisioning a
least-privilege Git push credential are privileged deployment actions. They are intentionally not
performed by the implementation test suite.

After those actions are approved, install under the dedicated account:

```bash
mkdir -p ~/.config/codex-invoker ~/.config/systemd/user
cp deploy/env.example ~/.config/codex-invoker/env
cp config/projects.example.json config/projects.json
cp deploy/systemd/* ~/.config/systemd/user/
chmod 700 ~/.config/codex-invoker
chmod 600 ~/.config/codex-invoker/env config/projects.json
pnpm install --frozen-lockfile
pnpm build
pnpm preflight
pnpm migrate
systemctl --user daemon-reload
systemctl --user enable --now codex-invoker.target
```

Run production preflight with `CODEX_INVOKER_REQUIRE_DEDICATED_USER=1`. The dedicated principal
must complete `codex login` and must receive only the Git credential needed for registered target
branches.

## Process commands

For local development, use separate terminals:

```bash
pnpm dev:api
pnpm dev:worker
```

For a built release:

```bash
pnpm start:api
pnpm start:worker
```

## First Decision request

The API is local-only. Replace the example fields with an explicitly approved Decision and use a
new caller-generated idempotency key:

```bash
curl --fail-with-body \
  --request POST http://127.0.0.1:8787/v1/decisions \
  --header 'Content-Type: application/json' \
  --header 'Idempotency-Key: approval-20260816-example-001' \
  --data '{
    "projectId": "example-docs",
    "source": "chatgpt-approved-decision",
    "status": "approved",
    "summary": "Clarify one canonical contract",
    "rationale": "The approved design must be reflected in the repository",
    "canonicalOwners": ["gameplay"],
    "relatedDocs": ["docs/gameplay/index.md"],
    "constraints": ["Documentation only"],
    "implementationImpact": "Canonical documentation update",
    "approvedAt": "2026-08-16T00:00:00.000Z"
  }'
```

## Recovery

- Restarting the worker performs startup reconciliation before claiming queued work.
- Expired in-flight attempts are abandoned and rebuilt from the remote target branch.
- A Task left in `pushing` is reconciled against its recorded commit and base SHAs.
- A remote move triggers bounded stale retry; exhaustion becomes `action-required`.
- Never delete a mirror or worktree by hand while the worker is active.
