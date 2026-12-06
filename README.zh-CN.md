<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg" />
  <img src="assets/logo.svg" alt="agy-github logo" width="84" />
</picture>

# agy-github

**用 Google Antigravity 一站式安全管理 GitHub — 零明文 OAuth 登录、官方远程 MCP（48+ 工具）与四级 `Turbo` 硬护栏**

[![版本](https://img.shields.io/github/v/tag/antigravity-plugins/agy-github?label=version&sort=semver&style=flat-square&color=38BDF8&labelColor=0F172A)](CHANGELOG.md)
[![CI](https://img.shields.io/github/actions/workflow/status/antigravity-plugins/agy-github/ci.yml?branch=main&label=CI&style=flat-square&logo=githubactions&logoColor=white&labelColor=0F172A)](https://github.com/antigravity-plugins/agy-github/actions/workflows/ci.yml)
[![GitHub Stars](https://img.shields.io/github/stars/antigravity-plugins/antigravity-plugins?style=flat-square&label=Suite%20Stars&color=FACC15&labelColor=0F172A)](https://github.com/antigravity-plugins/antigravity-plugins)
[![30s 在线体验](https://img.shields.io/badge/Live_Playground-30s_Interactive_Demo-0052FF?style=flat-square&labelColor=0F172A)](https://antigravity-plugins.github.io/#github)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-22C55E?style=flat-square&logo=node.js&logoColor=white&labelColor=0F172A)](#快速开始)
[![零运行期依赖](https://img.shields.io/badge/runtime%20deps-0-38BDF8?style=flat-square&labelColor=0F172A)](#架构原理与方案对比)
[![支持平台](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-64748B?style=flat-square&labelColor=0F172A)](#快速开始)
[![MIT 协议](https://img.shields.io/badge/license-MIT-22C55E?style=flat-square&labelColor=0F172A)](LICENSE)
[![Glama MCP Server](https://glama.ai/mcp/servers/antigravity-plugins/agy-github/badges/score.svg)](https://glama.ai/mcp/servers/antigravity-plugins/agy-github)

[English](README.md) · 简体中文 · [能帮你管理什么](#在-antigravity-中能帮你管理什么) · [快速开始](#快速开始) · [架构对比](#架构原理与方案对比) · [四级护栏](#四级-pretooluse-安全护栏) · [工具手册](#工具与能力清单) · [策略与 CLI](#策略配置与-cli) · [常见问题](#常见问题排查)

</div>

<br />

> **所属套件：[Antigravity Plugins & Skills Suite](https://github.com/antigravity-plugins/antigravity-plugins)** — 欢迎前往 [**antigravity-plugins.github.io/#github**](https://antigravity-plugins.github.io/#github) 在线实测 4 级护栏拦截规则，并在总仓 **[antigravity-plugins/antigravity-plugins](https://github.com/antigravity-plugins/antigravity-plugins)** 点亮 ⭐ **Star**；可与 [`agy-memory-harness`](https://github.com/antigravity-plugins/agy-memory-harness)、[`agy-context-monitor`](https://github.com/antigravity-plugins/agy-context-monitor)、[`agy-cua-desktop`](https://github.com/antigravity-plugins/agy-cua-desktop) 与 [`agy-github`](https://github.com/antigravity-plugins/agy-github) 通过旗舰总仓一键组合安装。

**`agy-github`** 为 **Google Antigravity**（Desktop 2.0、CLI `agy` 与 IDE）提供**零明文落盘**的 GitHub 全权接入方案：复用 **GitHub CLI (`gh`) 系统凭据库** 的 OAuth 登录态，通过**零第三方依赖的本地 Node.js 桥接器**透明代理 GitHub 官方远程 MCP（`https://api.githubcopilot.com/mcp/`），内置兼容 Windows 终端沙盒代理证书的 **`github_api`（REST v3 / GraphQL v4）**，并由 **四级 `PreToolUse` 硬性护栏** 守住 `Turbo` 自动执行模式下的安全红线。

| 磁盘明文令牌 | Windows 沙盒代理证书 | 官方远程 MCP + REST/GraphQL | `Turbo` 模式风控 |
| :---: | :---: | :---: | :---: |
| **0**<br><sub>OAuth 仅存于系统凭据管理器 / Keychain</sub> | **Node `fetch`**<br><sub>原生信任 `NODE_EXTRA_CA_CERTS`</sub> | **46+ 官方工具 + `github_api`**<br><sub>登录后自动热加载，无需重启宿主</sub> | **4 级 `PreToolUse`**<br><sub>高危操作强制 `force_ask`，印 Token 直接 `deny`</sub> |

---

## 在 Antigravity 中能帮你管理什么

如果你正在使用 **Google Antigravity**（Desktop 2.0、CLI `agy` 或 IDE）进行日常开发与仓库维护，**`agy-github`** 能让 Antigravity **安全、免明文、全功能地管理你的 GitHub**：

- **告别配置文件里的明文 Token**：无需在 `mcp_config.json` 写死 PAT，同时解决直接配置官方远程 MCP（`https://api.githubcopilot.com/mcp/`）因缺乏 DCR 接口报 `404` 的问题——直接复用系统凭据库里的 `gh` OAuth 登录态并自动热加载 46+ 官方工具。
- **彻底解决 Windows 沙盒代理报错**：内置沙盒证书兼容的 **`github_api`（Node `fetch`，原生信任 `NODE_EXTRA_CA_CERTS`）**，绕开 Go 版 `gh.exe` 在 Windows 代理沙盒内频繁触发的 `x509` 未知证书错误。
- **`Turbo` 自动模式也能放心全权托管**：四级 `PreToolUse` 硬性护栏让日常只读与特性分支协作零弹窗直通，而删库、改公开/私有可见性、直推 `main`、合并 PR 与改 Secrets 等操作强制弹窗确认，印 Token 命令直接 `deny`。

### 六大日常 GitHub 管理场景

| 管理场景 | Antigravity 能为你自动化完成的事 |
| :--- | :--- |
| **全账号仓库盘点与设置** | 一键盘点公私有仓库、查看 Star / Topics / API 配额，新建仓库，或在确认后修改仓库简介、Topics、可见性与归档状态 |
| **分支、提交与 PR 全流程** | 创建特性分支、纯净提交代码、推送分支、创建与更新 Pull Request、查看 Diff 与回复审查意见，在二次确认后安全合并 PR |
| **Issue 检索与跨库搜代码** | 全网与多库快速搜索代码/提交记录，读取与整理 Issue、贴标签、写评论、拆分子任务（Sub-issues） |
| **GitHub Actions CI/CD 排障** | 查询工作流与运行状态、定位构建/测试失败原因、检查仓库 Actions 权限，以及按需手动触发工作流 |
| **版本 Tag 与开源 Release 发布** | 规范创建语义化版本 Tag、整理中英文发布说明并正式发布 GitHub Release（内置 `force_ask` 确认防线） |
| **`Turbo` 模式防误操作与防泄密** | 只读查询与 `feat/*` 分支免打扰放行；高危写入与受保护分支强制拦截确认；任何暴露 Token 或 `hosts.yml` 的命令硬阻断 |

---

## 快速开始

**环境要求**：**Node.js >= 20** + 官方 **[GitHub CLI (`gh`)](https://cli.github.com/)**。

### 1. 一键安装插件

**Windows（PowerShell）：**
```powershell
irm https://raw.githubusercontent.com/antigravity-plugins/agy-github/main/install.ps1 | iex
```

**macOS / Linux：**
```bash
curl -fsSL https://raw.githubusercontent.com/antigravity-plugins/agy-github/main/install.sh | sh
```

<details>
<summary>更多安装方式（本地克隆、按项目目录安装、独立 MCP 客户端、<code>agy</code> CLI、让 Antigravity 自动安装）</summary>

#### 本地克隆安装（全平台通用）
```bash
git clone https://github.com/antigravity-plugins/agy-github.git
cd agy-github
node scripts/install.mjs install
```

#### 按项目仓库安装（`.agents/plugins/agy-github`）
```bash
node scripts/install.mjs install --project /path/to/your-repo
```

#### 输出独立 MCP 配置（Claude Code、Codex、Cursor 等）
```bash
node scripts/install.mjs mcp-config
```

#### 使用 `agy` 官方 CLI
```bash
agy plugin install /path/to/agy-github
agy plugin enable agy-github
```

#### 让 Antigravity 直接安装
```text
请将 https://github.com/antigravity-plugins/agy-github.git 克隆到 ~/.gemini/config/plugins/agy-github，运行 `node ~/.gemini/config/plugins/agy-github/scripts/install.mjs install`，并用 github_doctor 验证状态。
```

</details>

> **Glama MCP 目录与在线调试：** 可前往 [agy-github Glama 主页](https://glama.ai/mcp/servers/antigravity-plugins/agy-github) 浏览在线工具 Schema 与质量评分（TDQS），并通过 [MCP Inspector](https://glama.ai/mcp/inspector) 在线预览与调试。

### 2. 一键完成浏览器 OAuth 登录

安装后在本机终端运行一次登录脚本（同步通过 `gh auth setup-git` 打通本机 `git` HTTPS 免密拉取与推送）：

**Windows（PowerShell）：**
```powershell
& "$env:USERPROFILE\.gemini\config\plugins\agy-github\login.ps1"
```

**macOS / Linux：**
```bash
sh "$HOME/.gemini/config/plugins/agy-github/login.sh"
```

### 3. 在 Antigravity 中验证

在对话中运行 `/github` 或让 Agent 调用 `github_doctor`，即可实时查看当前登录账号、已授权 scopes、`git` 凭据助手与官方远程 MCP 工具热加载结果（无需重启 Antigravity）。

---

## 架构原理与方案对比

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-zh-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/architecture-zh-light.svg" />
    <img alt="agy-github 零明文 OAuth 桥接与四级硬护栏架构图" src="assets/architecture-zh-light.svg" width="100%" />
  </picture>
</p>

| 维度 | 裸填官方远程 `serverUrl` | 配置文件写死静态 PAT | 沙盒内直接跑 `gh.exe` | **`agy-github` `v0.1.0`** |
| :--- | :--- | :--- | :--- | :--- |
| **OAuth 登录态** | 远端缺少 DCR 接口报 `404` | 需手工申请并定期更换 | 仅宿主机正常 | **浏览器一键授权 + 自动热加载工具** |
| **密钥落盘风险** | 令牌缓存文件 | **明文密钥写在配置里** | 系统凭据库 | **系统凭据管理器 / Keychain（零明文落盘）** |
| **Windows 沙盒 TLS** | — | — | Go 编译忽略 `SSL_CERT_FILE` 报 `x509` | **Node `fetch` 原生信任 `NODE_EXTRA_CA_CERTS`** |
| **仓库配置 / 翻页** | 部分能力缺失 | 需手工拼 curl | 沙盒内请求失败 | **`github_api` REST 自动分页 + GraphQL** |
| **`Turbo` 模式风控** | 无 | 无 | 无 | **四级 `PreToolUse` + 子 Shell 解包 + SSRF 防护** |

---

## 四级 `PreToolUse` 安全护栏

同时拦截 `run_command`、`mcp_agy-github_github_*`、`call_mcp_tool`、`mcp_agy-fast_fast_run_checks` 与 `mcp_agy-fast_fast_apply_edits`（检查 `verify` 参数），实现软规则（[AGENTS.md](rules/AGENTS.md)）+ 硬钩子双层防线：

| 风险等级 | 覆盖操作范围 | 钩子输出 | 实际效果 |
| :--- | :--- | :---: | :--- |
| **Tier 0 · 只读与诊断** | 仓库/PR/Issue/Actions 查询、`git status/diff/log/clone/fetch`、`github_doctor`、`github_api` (`GET`/`HEAD`/GraphQL `query`) | `{"decision":"allow"}` | 零弹窗干扰，极速放行 |
| **Tier 1 · 常规协作** | 新建特性分支、`git push` 到 `feat/*` / `fix/*`、创建 Issue/PR、创建私有仓库（`private: true`）或草稿 Release | `{"decision":"allow"}` | 流畅放行；由软规则约束不提交密钥与 `.env` |
| **Tier 2 · 高危 / 不可逆** | 删库、归档、改名、转让、改可见性、创建公开库（未设 `private: true`）、`git push -f` / `-uf` / `--all` / `+ref` / `:ref`、直推或直写 `main`/`master`/`prod`/`production`/`release`、合并 PR、增删改 Secrets/Keys/Webhooks/Environments/Rulesets、发布非草稿正式 Release | `force_ask` | **无视缓存授权与 `Turbo` 模式**，执行前强制弹出原生确认卡片 |
| **Tier 3 · 凭据防泄露** | 打印 `gh auth token`、`gh auth status --show-token`、`git credential fill`、读取 `hosts.yml` / `mcp_oauth_tokens.json`、读取或回显 `GH_TOKEN` / `GITHUB_TOKEN` / `AGY_GITHUB_TOKEN` | `deny` | **直接硬阻断**，严禁令牌进入聊天记录或云端上下文 |

### 纵深防御机制

- **子 Shell 与编码包装解包**：递归检测 `$(...)`、反引号子命令、`cmd /c`、`sh -c` / `bash -c`、`powershell -Command`，并自动解码 UTF-16LE Base64 `-EncodedCommand`（无法解析时强制 `force_ask`）。
- **SSRF 与跨站重定向隔离**：[mcp-server.mjs](scripts/mcp-server.mjs) 对上游地址实施严格白名单（仅放行 `api.github.com` 与 `api.githubcopilot.com`），强制 `redirect: "manual"` 对每一跳重定向及 `Link rel="next"` 分页链接复核域名，严防 `Bearer` 令牌跨站泄露。
- **报错密钥脱敏与 UTF-8 安全裁剪**：所有异常消息自动经 `redactSecrets` 清洗令牌特征，大体积响应按 UTF-8 字节边界安全截断（`maxOutputBytes`，默认 `65536` 字节）。

---

## 工具与能力清单

### 内置常驻工具（`mcp_config.json`）

| 工具名 | 职责说明 | 核心参数 |
| :--- | :--- | :--- |
| **`github_doctor`** | 一键体检：`gh` CLI 路径与版本、登录账号与 OAuth scopes、API 配额、远程 MCP 连通与工具数、`git` 凭据助手及当前生效护栏策略（令牌自动脱敏）。 | `refresh?: boolean` |
| **`github_api`** | 通过沙盒证书兼容的 Node `fetch` 调用任意 GitHub REST v3 或 GraphQL v4 接口。 | `method`, `endpoint`, `query`, `body`, `graphql`, `variables`, `paginate`, `maxPages` |

### 代理挂载的官方远程 MCP 工具（46+ 按需懒加载工具）

完成登录后自动从 `https://api.githubcopilot.com/mcp/` 热加载全部官方工具，覆盖仓库代码读写（`create_or_update_file`、`push_files`、`delete_file`）、分支与提交、Issue、Pull Request（`create_pull_request`、`merge_pull_request`、审查评论）、代码搜索、Release/Tag 及安全扫描；支持通过 `AGY_GITHUB_TOOLSETS` 或 `policy.json` 中的 `toolsets` 按需裁剪工具集。

---

## 策略配置与 CLI

### 对话常用示例

- *“运行 `github_doctor` 检查当前 GitHub 登录态、授权范围和远程 MCP 工具加载状态。”*
- *“用 `github_api` 盘点我账号下最近更新的公私有仓库和未关闭 PR。”*
- *“切到 `feat/docs` 分支提交改动（注意排除 `.env`），推送并帮我发起一个 PR。”*

### 命令行管理（`scripts/install.mjs`）

```bash
# 查看当前生效护栏策略
node ~/.gemini/config/plugins/agy-github/scripts/install.mjs policy --show

# 针对个人小仓库放开 main 直推确认，保留 PR 合并与删库确认
node ~/.gemini/config/plugins/agy-github/scripts/install.mjs policy --confirm-main off --confirm-merge on

# 自定义受保护分支与单次响应字节上限（4096..524288）
node ~/.gemini/config/plugins/agy-github/scripts/install.mjs policy --protected-branches main,master,release --max-bytes 65536

# 恢复默认严格策略
node ~/.gemini/config/plugins/agy-github/scripts/install.mjs policy --reset

# 运行完整插件与宿主机体检
node ~/.gemini/config/plugins/agy-github/scripts/install.mjs doctor
```

### 策略配置项（`~/.gemini/config/agy-github-policy.json` 或 `${PLUGIN_DATA}/policy.json`）

| 字段 | 默认值 | 说明 |
| :--- | :---: | :--- |
| `protectedBranches` | `["main","master","prod","production","release"]` | 触发直推/直写确认的受保护分支列表 |
| `confirmProtectedBranchWrite` | `true` | 向受保护分支推送或写文件时触发 `force_ask` |
| `confirmPullRequestMerge` | `true` | 合并 PR 时触发 `force_ask` |
| `confirmRepoVisibilityChange` | `true` | 改可见性或创建公开仓库时触发 `force_ask` |
| `confirmRepoDeleteOrTransfer` | `true` | 删库、归档、改名、转让时触发 `force_ask` |
| `confirmForcePushAndRefDelete` | `true` | `--force` / `-uf` / `+ref` / `:ref` 时触发 `force_ask` |
| `confirmSecretsAndSecurity` | `true` | 改 Secrets/Keys/Webhooks/Environments/Rulesets 时触发 `force_ask` |
| `confirmPublicRelease` | `true` | 发布正式非草稿 Release 或删除 Release 时触发 `force_ask` |
| `blockTokenExfiltration` | `true` | 硬阻断（`deny`）暴露明文 Token 或读取 `hosts.yml` 的命令 |
| `maxOutputBytes` | `65536` | UTF-8 安全输出字节上限（支持环境变量 `AGY_GITHUB_MAX_BYTES` 覆盖） |

### `--cli` 直连模式（供 Swarm / 脚本调用）

```bash
node ~/.gemini/config/plugins/agy-github/scripts/mcp-server.mjs --cli doctor
node ~/.gemini/config/plugins/agy-github/scripts/mcp-server.mjs --cli api GET "/user/repos?sort=updated&per_page=10"
node ~/.gemini/config/plugins/agy-github/scripts/mcp-server.mjs --cli graphql "query { viewer { login } }"
```

---

## 常见问题排查

<details>
<summary><strong>1. Windows 终端沙盒下直接运行 <code>gh api</code> 报 <code>x509: certificate signed by unknown authority</code></strong></summary>

Antigravity Windows 沙盒会注入代理证书环境变量 `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`，而 Go 编译的 `gh.exe` 在 Windows 上默认只读系统根证书池导致校验失败。请直接使用内置的 **`github_api`** 工具（基于 Node `fetch`，原生信任沙盒代理证书）。

</details>

<details>
<summary><strong>2. 未登录前为什么只看到 <code>github_doctor</code> 和 <code>github_api</code> 两个工具？</strong></summary>

未检测到 `gh` OAuth 登录态时，插件会自动优雅降级为本地双工具；在终端完成 `login.ps1` / `login.sh` 后，桥接器会在数秒内（或调用 `github_doctor(refresh: true)` 时）自动发送 `notifications/tools/list_changed` 热加载全部 46+ 官方远程工具。

</details>

<details>
<summary><strong>3. 如何查看插件内置的 Agent 行为规则与技能手册？</strong></summary>

常驻路由与提交卫生规则见 [rules/AGENTS.md](rules/AGENTS.md)，`/github` 操作手册见 [skills/github/SKILL.md](skills/github/SKILL.md)。

</details>

---

## 关联插件套件与 Star 支持

`agy-github` 隶属于 **[Antigravity Plugins & Skills Suite (`antigravity-plugins/antigravity-plugins`)](https://github.com/antigravity-plugins/antigravity-plugins)** 纯原创全栈插件矩阵，可单仓运行，也可通过总仓一条命令组合安装：

| 仓库 | 定位 | 核心能力 |
| :--- | :--- | :--- |
| **[antigravity-plugins](https://github.com/antigravity-plugins/antigravity-plugins)** | 旗舰门户总仓 | 跨平台交互安装器（`suite.mjs`）、零开销纯技能元插件、跨插件实战编排与工程规范 |
| **[agy-memory-harness](https://github.com/antigravity-plugins/agy-memory-harness)** | 认知与记忆层 (`v0.4.0`) | 实时会话跟随轨迹中文透视、项目⇄全局技能规则工坊与零 Git 污染五轨记忆 |
| **[agy-context-monitor](https://github.com/antigravity-plugins/agy-context-monitor)** | 算力与缓存层 (`v1.0.0`) | 精确上下文窗口占用、三类缓存命中率、`1:0.1:5` 等效额度、`tok/s` 测速与 Windows 顶栏胶囊 |
| **[agy-cua-desktop](https://github.com/antigravity-plugins/agy-cua-desktop)** | 本机桌面与浏览器 (`v0.2.0`) | 5 级脚本优先、后台不抢鼠的桌面 GUI 与已登录 Chrome/Edge 自动化（`<150 ms` COM 内省） |
| **[agy-github](https://github.com/antigravity-plugins/agy-github)** *（当前仓库）* | GitHub 与安全护栏 (`v0.1.0`) | 零明文 `gh` OAuth 桥接 GitHub 官方远程 MCP（46+ 工具）、沙盒安全 `github_api` 与四级 `Turbo` 硬护栏 |

如果 `agy-github` 帮你省下了繁琐的令牌配置排查时间、守住了 `Turbo` 自动执行下的安全底线，欢迎在 [antigravity-plugins.github.io/#github](https://antigravity-plugins.github.io/#github) 在线体验护栏测试并前往旗舰总仓 **[antigravity-plugins/antigravity-plugins](https://github.com/antigravity-plugins/antigravity-plugins)** 点一颗 ⭐ **Star** 支持整个套件！

## 参与贡献、安全与许可证

- [贡献指南](CONTRIBUTING.md)
- [安全策略](SECURITY.md)
- [更新日志](CHANGELOG.md)
- [MIT 许可证](LICENSE)
