# Changelog

All notable changes to **`agy-github`** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.1.0] - 2026-12-06

### Added
- **Zero-plaintext GitHub bridge (`scripts/mcp-server.mjs`)**: Proxies GitHub's official remote MCP (`https://api.githubcopilot.com/mcp/`) over Streamable HTTP (SSE + JSON + `Mcp-Session-Id`) using short-lived in-memory tokens read via `gh auth token` (60s TTL), with `notifications/tools/list_changed` hot-loading after login.
- **Sandbox-safe `github_api` & `github_doctor` (`--cli` capable)**: Built-in REST v3 (automatic `Link rel="next"` pagination) and GraphQL v4 tool using Node `fetch` (natively trusts `NODE_EXTRA_CA_CERTS` in Windows sandboxes), 64 KB UTF-8 safe response bounding, cross-platform `gh`/`git` discovery, and `~/.gitconfig` credential helper fallback.
- **4-tier `PreToolUse` safety guardrail (`hooks.json` + `scripts/pre-tool-guard.mjs`)**: Cross-shell zero-metacharacter multi-path loader enforcing `force_ask` on Tier 2 destructive/protected-branch/secret/release operations (across `run_command`, `mcp_agy-github_github_*`, `call_mcp_tool`, and `agy-fast` `run_checks` / `apply_edits.verify`), hard `deny` on Tier 3 token exfiltration, and explicit `{"decision":"allow"}` passthrough on Tier 0–1 calls.
- **Cross-platform installer & login helpers (`scripts/install.mjs`, `install.ps1`, `install.sh`, `login.ps1`, `login.sh`)**: Full `install`, `update` (`AGENTS.local.md` preservation), `uninstall`, `doctor`, `policy`, `mcp`, and `mcp-config` lifecycle CLI plus Language Server hot-refresh integration.
- **Automated test suite & CI (`test/guard.test.mjs`, `test/mcp-bridge.test.mjs`, `.github/workflows/ci.yml`)**: 50 guardrail unit/shell tests plus E2E Streamable HTTP SSE/JSON MCP bridge, CLI lifecycle, and multi-OS syntax tests.
