# GitHub Control & Guard (`agy-github`) 行为规范

1. **工具路由优先级**
   - **结构化查改与代码探索**：优先使用 `agy-github_github` 挂载的 GitHub 官方远程 MCP 工具（读写仓库文件、搜索代码、查建 Issue / PR、查 Actions）。
   - **账号级管理、GraphQL 与终端沙盒兜底**：涉及修改仓库设置/可见性/归档、批量盘点公私有仓库、GraphQL 查询，或在 Antigravity Windows 终端沙盒内调 GitHub API 时，优先使用 **`github_api`** MCP 工具（Node `fetch` 原生信任沙盒代理证书，避免 Go 版 `gh.exe` 在 Windows 沙盒内忽略 `SSL_CERT_FILE` 报错）。
   - **本地 Git 仓库操作**：克隆、切换分支、提交与推送代码使用本机 `git` CLI（已通过 `gh auth setup-git` 联动凭据）。

2. **高危操作确认与透明原则**
   - 以下操作受 `PreToolUse` 硬护栏（`force_ask`）强制把关，触发前**必须**在对话中向用户清楚说明目标仓库、分支及影响范围：
     - 仓库删库、转让、归档、改名、更改可见性（尤其是私有转公开）；
     - 强制推送（`git push -f` / `--force-with-lease`）、删除远端分支或 Tag；
     - 直接向受保护分支（`main` / `master` / `prod` / `production` / `release`）推送或修改文件，或合并 PR；
     - 增删改 Secrets / Variables / Deploy Keys / SSH & GPG Keys / Webhooks / 协作者 / 分支保护规则；
     - 发布非草稿正式 Release 或删除 Release / Package。

3. **凭证与提交卫生**
   - **严禁**打印、读取或转储 `gh auth token`、`hosts.yml`、`mcp_oauth_tokens.json` 或任何 GitHub Token 环境变量。
   - 提交或推送代码前务必确认没有把 `.env`、私钥（`.pem`/`.key`）、API Key 或凭据文件纳入变更集。
