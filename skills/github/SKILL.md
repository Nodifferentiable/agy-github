---
name: github
description: >-
  Manage GitHub repositories, issues, pull requests, releases, Actions, and account
  settings through agy-github (official remote MCP + sandbox-safe github_api + git CLI)
  while respecting Tier 0-3 safety guardrails. Use when inspecting or administering the
  user's GitHub account, repositories, PRs, Issues, or CI workflows.
---

# GitHub Account & Repository Runbook (`agy-github`)

## 1. 自检与状态确认

始终先调用 `github_doctor` 检查：
- `gh` CLI 是否已安装及当前登录账号名（`login`）；
- 已授权的 OAuth Scopes（是否包含 `repo`、`workflow`、`delete_repo` 等）；
- 官方远程 MCP (`https://api.githubcopilot.com/mcp/`) 是否连接并已加载工具列表；
- `git.credentialHelpers` 与 `PreToolUse` 安全护栏（`hooksPresent`、`effectivePolicy`）是否正常。

如未登录，提示用户在自己的终端运行插件目录下的 `login.ps1`（Windows）或 `login.sh`（macOS / Linux），或运行 `gh auth login --hostname github.com --git-protocol https --web --scopes "repo,workflow,read:org,gist,project,read:project,notifications,delete_repo"`，完成后再调用 `github_doctor(refresh: true)`。

## 2. 常用任务路由

### A. 盘点账号仓库（公有 + 私有，支持自动分页）
使用 `github_api`：
- `method`: `"GET"`
- `endpoint`: `"/user/repos"`
- `query`: `{"affiliation": "owner,collaborator,organization_member", "sort": "updated", "per_page": 30}`
- 如仓库较多，设置 `paginate: true`、`maxPages: 5` 自动沿 `Link rel="next"` 翻页。

### B. 查看并排查 GitHub Actions 失败日志
1. `github_api` (`GET /repos/{owner}/{repo}/actions/runs?per_page=10`) 定位失败的 `run_id`。
2. `github_api` (`GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs`) 定位失败的 Job 与 Step。

### C. 特性分支开发与 PR 协作（零打扰流）
1. 本地 `git checkout -b feat/<name>` 并提交变更（注意检查 `git status` 排除 `.env` 或密钥文件）。
2. `git push -u origin feat/<name>` 推送到特性分支（Tier 1 流畅放行）。
3. 使用官方 MCP 工具或 `github_api` (`POST /repos/{owner}/{repo}/pulls`) 创建 PR。
4. 合并 PR（`merge_pull_request` / `PUT /repos/{owner}/{repo}/pulls/{number}/merge`）会触发 Tier 2 `force_ask` 确认弹窗，等待用户确认后执行。

### D. 仓库创建、设置与生命周期管理
- 新建私有仓库时请显式传入 `private: true`（Tier 1 放行）；未设置 `private: true` 创建公开仓库会触发 Tier 2 `force_ask` 确认。
- 修改设置或删库使用 `github_api` 发起 `PATCH /repos/{owner}/{repo}`（改简介、Topic、默认分支、归档、可见性）或 `DELETE /repos/{owner}/{repo}`；触发高危确认前，先在回复中向用户说明目标仓库及变更前后差异。

## 3. 自定义护栏策略 (`policy.json` / CLI)

可通过插件脚本查看或调整策略（持久化至 `~/.gemini/config/agy-github-policy.json`，或放在 `${PLUGIN_DATA}/policy.json`）：

```bash
node scripts/install.mjs policy --show
node scripts/install.mjs policy --confirm-main off --confirm-merge on
node scripts/install.mjs policy --reset
```
