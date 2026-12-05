# Contributing to `agy-github`

Thanks for contributing! `agy-github` follows a **`main` + `dev`** branching model so `main` stays releasable and safe for one-command installers (`install.sh` / `install.ps1`) and direct `git clone` users.

## Branching Model

| Branch | Role | Protection |
| :--- | :--- | :--- |
| `main` | Stable released code only (`vX.Y.Z` tags) | Protected: PR + passing Linux/macOS/Windows CI required; no direct push or force-push |
| `dev` | Active integration branch for upcoming releases | Default target for feature/fix PRs |
| `feat/*`, `fix/*`, `docs/*` | Short-lived topic branches branched from `dev` | Deleted after PR merge |

## Submitting a Pull Request

1. Branch off `dev`:
   ```bash
   git checkout dev && git pull origin dev
   git checkout -b feat/your-topic
   ```
2. Make your edits and run the full test suite locally:
   ```bash
   npm test
   ```
   This executes all three verification gates:
   - `test/guard.test.mjs` — `PreToolUse` safety matrix, subshell/`-EncodedCommand` unwrapping, and cross-shell `hooks.json` execution;
   - `test/mcp-bridge.test.mjs` — Streamable HTTP SSE/JSON MCP bridge, `toolSummary` stripping, REST pagination, UTF-8 byte boundary bounding, SSRF URL allowlist, and `install.mjs` CLI lifecycle;
   - `test/privacy-and-integrity.test.mjs` — Zero-PII/secret literal scan, manifest/schema parity, and SVG/README link verification.
3. Verify diagnostics if modifying runtime behavior:
   ```bash
   node scripts/install.mjs doctor --no-ls
   ```
4. Open a PR targeting **`dev`**.

## Release Flow (Maintainers)

1. Bump `version` consistently in `package.json`, `plugin.json`, and `SERVER_VERSION` in `scripts/mcp-server.mjs`, add `## [X.Y.Z] - YYYY-MM-DD` to `CHANGELOG.md`, run `npm test`, and commit.
2. Merge `dev` -> `main` via PR (keeping commit history clean).
3. Tag `main` and push `vX.Y.Z`.
