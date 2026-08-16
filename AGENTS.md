# Codex Invoker agent contract

This repository is a privileged local executor. Preserve these boundaries:

- It is independent from Nest and codex-home.
- Never use a user's normal working checkout for automated tasks.
- Codex may edit only its ephemeral task worktree and may not commit or push.
- The orchestrator must validate the real Git/filesystem state before commit.
- Git credentials and network access must not reach the Codex subprocess.
- Project-specific policy comes from the project registry; do not introduce a
  global documentation vocabulary.
- API ingress and the worker remain separate processes.
- Do not expose the API publicly until authentication, replay protection, and
  rate limiting are implemented.
- Integration tests must use temporary local Git repositories.
- Do not commit or push unless the user explicitly authorizes it.
