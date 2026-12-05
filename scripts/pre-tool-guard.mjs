// agy-github PreToolUse Safety Guard (zero-dependency ESM)
// Evaluates shell commands (run_command / fast_run_checks / fast_apply_edits.verify)
// and MCP tool calls (agy-github_github_*) across 4 risk tiers:
// - Tier 0-1 (safe reads & normal feature-branch collaboration): {"decision":"allow"} (explicit allow passthrough)
// - Tier 2 (destructive/irreversible/protected-branch/secret/release ops): force_ask
// - Tier 3 (token exfiltration): deny

import fs from "node:fs";
import path from "node:path";
import { DEFAULT_POLICY, loadPolicy } from "./policy.mjs";

export { DEFAULT_POLICY, loadPolicy };

const MAX_STDIN_BYTES = 512 * 1024;
const GITHUB_MCP_PREFIX = "mcp_agy-github_github_";
const GITHUB_SERVER_NAME = "agy-github_github";
const FAST_RUN_CHECKS_TOOL = "mcp_agy-fast_fast_run_checks";
const FAST_APPLY_EDITS_TOOL = "mcp_agy-fast_fast_apply_edits";
const FAST_SERVER_NAME = "agy-fast_fast";

async function readStdin(timeoutMs = 800) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const tryParseComplete = (buf) => {
      const txt = buf.toString("utf8").trim();
      if (!txt.startsWith("{") || !txt.endsWith("}")) return false;
      try {
        JSON.parse(txt);
        return true;
      } catch {
        return false;
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", finish);
      process.stdin.off("close", finish);
      process.stdin.off("error", finish);
      process.stdin.pause();
      if (typeof process.stdin.unref === "function") {
        process.stdin.unref();
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    };

    const onData = (chunk) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (total + buf.length > MAX_STDIN_BYTES) {
        chunks.push(buf.subarray(0, Math.max(0, MAX_STDIN_BYTES - total)));
        finish();
        return;
      }
      chunks.push(buf);
      total += buf.length;
      if (tryParseComplete(Buffer.concat(chunks))) {
        finish();
      }
    };

    const timer = setTimeout(finish, timeoutMs);
    process.stdin.on("data", onData);
    process.stdin.once("end", finish);
    process.stdin.once("close", finish);
    process.stdin.once("error", finish);
    process.stdin.resume();
  });
}

function parseArgsObject(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeBranchName(branch) {
  if (!branch || typeof branch !== "string") return "";
  return branch.trim().replace(/^refs\/heads\//i, "");
}

function isProtectedBranch(branch, policy) {
  const clean = normalizeBranchName(branch);
  if (!clean) return false;
  return policy.protectedBranches.some(
    (b) => String(b).toLowerCase() === clean.toLowerCase()
  );
}

function findGitDir(startDir) {
  if (!startDir) return null;
  let cur = path.resolve(startDir);
  for (let i = 0; i < 20; i++) {
    const dotGit = path.join(cur, ".git");
    try {
      if (fs.existsSync(dotGit)) {
        const st = fs.statSync(dotGit);
        if (st.isDirectory()) return dotGit;
        if (st.isFile()) {
          const content = fs.readFileSync(dotGit, "utf8");
          const m = /^gitdir:\s*(.+)$/im.exec(content);
          if (m) return path.resolve(cur, m[1].trim());
        }
      }
    } catch {
      return null;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function getCurrentGitBranch(cwd) {
  const gitDir = findGitDir(cwd);
  if (!gitDir) return "";
  try {
    const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    const m = /^ref:\s*refs\/heads\/(.+)$/i.exec(head);
    return m ? m[1].trim() : "";
  } catch {
    return "";
  }
}

function splitCommandSegments(cmdText) {
  const segments = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < cmdText.length; i++) {
    const ch = cmdText[i];
    const next = cmdText[i + 1] || "";

    if (quote) {
      if (quote === '"' && ch === "\\" && i + 1 < cmdText.length) {
        cur += ch + next;
        i++;
        continue;
      }
      if (quote === "'" && ch === "'" && next === "'") {
        cur += "''";
        i++;
        continue;
      }
      if (ch === quote) {
        quote = "";
      }
      cur += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }

    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      i++;
      continue;
    }

    if (ch === ";" || ch === "|" || ch === "\n" || ch === "\r") {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      continue;
    }

    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function tokenizeSegment(seg) {
  const tokens = [];
  let cur = "";
  let quote = "";
  let hasToken = false;

  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (quote) {
      if (quote === '"' && ch === "\\" && i + 1 < seg.length && (seg[i + 1] === '"' || seg[i + 1] === "\\")) {
        cur += seg[i + 1];
        i++;
        continue;
      }
      if (quote === "'" && ch === "'" && seg[i + 1] === "'") {
        cur += "'";
        i++;
        continue;
      }
      if (ch === quote) {
        quote = "";
        continue;
      }
      cur += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = "";
        hasToken = false;
      }
      continue;
    }

    hasToken = true;
    cur += ch;
  }
  if (hasToken) tokens.push(cur);
  return tokens;
}

function normalizeEndpoint(endpoint) {
  let ep = String(endpoint || "").trim();
  ep = ep.replace(/^https?:\/\/api\.github\.com/i, "");
  const qIdx = ep.indexOf("?");
  if (qIdx >= 0) ep = ep.slice(0, qIdx);
  return ep.replace(/^\/+/, "");
}

function tryParseJson(text) {
  if (!text || typeof text !== "string") return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function forceAsk(reason) {
  return {
    decision: "force_ask",
    reason: `⚠️ [GitHub 高危护栏] ${reason}`,
  };
}

const ALLOW = { decision: "allow" };

function isBlockedOrAsked(res) {
  return Boolean(res && res.decision && res.decision !== "allow");
}

function deny(reason) {
  return {
    decision: "deny",
    reason: `🛑 [GitHub 安全阻断] ${reason}`,
  };
}

function evaluateApiCall({ method, endpoint, body, bodyText, graphqlText }, policy) {
  const upperMethod = String(method || (graphqlText ? "POST" : "GET")).trim().toUpperCase();
  const ep = normalizeEndpoint(endpoint);
  const parsedBody = body && typeof body === "object" ? body : tryParseJson(bodyText);
  const rawBodyText = String(bodyText || (parsedBody ? JSON.stringify(parsedBody) : "") || "");
  const gql = String(graphqlText || parsedBody?.query || "");

  if (gql || ep === "graphql") {
    const combined = `${gql}\n${rawBodyText}`;
    if (/\bmutation\b/i.test(combined) || /\b(deleteRepository|archiveRepository|unarchiveRepository|transferRepository|changeRepositoryVisibility|mergePullRequest|enablePullRequestAutoMerge|deleteRef|createRelease|deleteRelease|updateBranchProtectionRule|deleteBranchProtectionRule|createRepositoryRuleset|updateRepositoryRuleset|deleteRepositoryRuleset|addSSHKey|deleteSSHKey|createSecret|deleteSecret)\b/i.test(combined)) {
      if (/\b(deleteRepository|archiveRepository|unarchiveRepository|transferRepository|changeRepositoryVisibility)\b/i.test(combined)) {
        return forceAsk("检测到 GraphQL 仓库级变更（删除/归档/转让/更改可见性），请确认后执行。");
      }
      if (/\b(mergePullRequest|enablePullRequestAutoMerge)\b/i.test(combined) && policy.confirmPullRequestMerge) {
        return forceAsk("检测到 GraphQL 合并 Pull Request 操作，请确认后执行。");
      }
      if (/\bdeleteRef\b/i.test(combined) && policy.confirmForcePushAndRefDelete) {
        return forceAsk("检测到 GraphQL 删除远端分支/Tag (deleteRef)，请确认后执行。");
      }
      if (/\b(updateRef|createCommitOnBranch)\b/i.test(combined)) {
        if (/\bforce\s*:\s*true\b/i.test(combined)) {
          return forceAsk("检测到 GraphQL 强制更新引用 (force: true)，请确认后执行。");
        }
        for (const b of policy.protectedBranches) {
          if (new RegExp(`refs/heads/${b}\\b|"branchName"\\s*:\\s*"${b}"`, "i").test(combined) && policy.confirmProtectedBranchWrite) {
            return forceAsk(`检测到 GraphQL 直接修改受保护分支 (${b})，请确认后执行。`);
          }
        }
      }
      if (/\b(updateBranchProtectionRule|deleteBranchProtectionRule|createRepositoryRuleset|updateRepositoryRuleset|deleteRepositoryRuleset|addSSHKey|deleteSSHKey|createSecret|deleteSecret)\b/i.test(combined) && policy.confirmSecretsAndSecurity) {
        return forceAsk("检测到 GraphQL 安全配置变更（密钥/SSH/分支保护规则），请确认后执行。");
      }
      if (/\bdeleteRelease\b/i.test(combined) && policy.confirmPublicRelease) {
        return forceAsk("检测到 GraphQL 删除 Release 操作，请确认后执行。");
      }
      if (/\bcreateRelease\b/i.test(combined) && !/\bisDraft\s*:\s*true\b/i.test(combined) && policy.confirmPublicRelease) {
        return forceAsk("检测到 GraphQL 发布非草稿 Release 操作，请确认后执行。");
      }
    }
    return ALLOW;
  }

  if (upperMethod === "GET" || upperMethod === "HEAD") {
    return ALLOW;
  }

  if (upperMethod === "DELETE") {
    if (/^repos\/[^/]+\/[^/]+$/i.test(ep) && policy.confirmRepoDeleteOrTransfer) {
      return forceAsk(`检测到删库请求 (DELETE /${ep})，该操作不可逆，请确认！`);
    }
    if (/^repos\/[^/]+\/[^/]+\/git\/refs\//i.test(ep) && policy.confirmForcePushAndRefDelete) {
      return forceAsk(`检测到删除远端引用请求 (DELETE /${ep})，请确认后执行。`);
    }
    if (/^repos\/[^/]+\/[^/]+\/contents\//i.test(ep)) {
      return forceAsk(`检测到删除仓库文件请求 (DELETE /${ep})，请确认后执行。`);
    }
    if (/(secrets|variables|keys|hooks|collaborators|protection|rulesets|environments|deploy_keys)/i.test(ep) && policy.confirmSecretsAndSecurity) {
      return forceAsk(`检测到删除安全/权限配置 (DELETE /${ep})，请确认后执行。`);
    }
    if (/(releases|packages)/i.test(ep) && policy.confirmPublicRelease) {
      return forceAsk(`检测到删除 Release / Package (DELETE /${ep})，请确认后执行。`);
    }
    return forceAsk(`检测到 GitHub DELETE 破坏性 API 请求 (DELETE /${ep})，请确认后执行。`);
  }

  if (/^repos\/[^/]+\/[^/]+\/transfer$/i.test(ep) && policy.confirmRepoDeleteOrTransfer) {
    return forceAsk(`检测到仓库所有权转让请求 (${upperMethod} /${ep})，请确认！`);
  }

  if (/^repos\/[^/]+\/[^/]+$/i.test(ep) && upperMethod === "PATCH") {
    const touchesVisibility =
      parsedBody &&
      ("private" in parsedBody || "visibility" in parsedBody);
    const touchesDangerousMeta =
      parsedBody &&
      ("archived" in parsedBody || "name" in parsedBody || "default_branch" in parsedBody);
    const rawMatchesRisk = /["']?(private|visibility|archived|default_branch)["']?\s*[:=]/i.test(rawBodyText);

    if ((touchesVisibility || rawMatchesRisk) && policy.confirmRepoVisibilityChange) {
      return forceAsk(`检测到修改仓库可见性/核心属性 (${upperMethod} /${ep})，请确认后执行。`);
    }
    if (touchesDangerousMeta && policy.confirmRepoDeleteOrTransfer) {
      return forceAsk(`检测到修改仓库归档/名称/默认分支 (${upperMethod} /${ep})，请确认后执行。`);
    }
    if (!parsedBody && !rawBodyText) {
      return forceAsk(`检测到修改仓库设置 (${upperMethod} /${ep})，请确认后执行。`);
    }
  }

  if (
    (/^repos\/[^/]+\/[^/]+\/pulls\/\d+\/merge$/i.test(ep) ||
      /^repos\/[^/]+\/[^/]+\/merges$/i.test(ep)) &&
    policy.confirmPullRequestMerge
  ) {
    return forceAsk(`检测到合并 Pull Request / 分支请求 (${upperMethod} /${ep})，请确认后执行。`);
  }

  if (/^repos\/[^/]+\/[^/]+\/contents\//i.test(ep) && (upperMethod === "PUT" || upperMethod === "POST")) {
    const targetBranch = parsedBody?.branch;
    if (!targetBranch && policy.confirmProtectedBranchWrite) {
      return forceAsk(`检测到直接写入仓库默认分支文件 (${upperMethod} /${ep}，未指定特性分支)，请确认后执行。`);
    }
    if (targetBranch && isProtectedBranch(targetBranch, policy) && policy.confirmProtectedBranchWrite) {
      return forceAsk(`检测到直接写入受保护分支 '${targetBranch}' (${upperMethod} /${ep})，请确认后执行。`);
    }
  }

  if (/^repos\/[^/]+\/[^/]+\/git\/refs/i.test(ep)) {
    const isForce = parsedBody?.force === true || /["']?force["']?\s*[:=]\s*true/i.test(rawBodyText);
    if (isForce && policy.confirmForcePushAndRefDelete) {
      return forceAsk(`检测到强制更新 Git 引用 (${upperMethod} /${ep})，请确认后执行。`);
    }
    for (const b of policy.protectedBranches) {
      if (new RegExp(`refs/heads/${b}$`, "i").test(ep) && policy.confirmProtectedBranchWrite) {
        return forceAsk(`检测到直接更新受保护分支引用 (${upperMethod} /${ep})，请确认后执行。`);
      }
    }
  }

  if (
    /(secrets|variables|keys|hooks|collaborators|protection|rulesets|environments|deploy_keys|vulnerability-alerts|automated-security-fixes|private-vulnerability-reporting)/i.test(ep) ||
    /^user\/(keys|gpg_keys|ssh_signing_keys|installations)/i.test(ep)
  ) {
    if (policy.confirmSecretsAndSecurity) {
      return forceAsk(`检测到修改密钥/协作者/分支保护/Webhook 配置 (${upperMethod} /${ep})，请确认后执行。`);
    }
  }

  if (/^repos\/[^/]+\/[^/]+\/releases$/i.test(ep) && upperMethod === "POST") {
    const isDraft = parsedBody?.draft === true || /["']?draft["']?\s*[:=]\s*true/i.test(rawBodyText);
    if (!isDraft && policy.confirmPublicRelease) {
      return forceAsk(`检测到发布非草稿正式 Release (${upperMethod} /${ep})，请确认后执行。`);
    }
  }

  if (/^repos\/[^/]+\/[^/]+\/releases\/\d+$/i.test(ep) && upperMethod === "PATCH") {
    const unDraft = parsedBody?.draft === false || /["']?draft["']?\s*[:=]\s*false/i.test(rawBodyText);
    if (unDraft && policy.confirmPublicRelease) {
      return forceAsk(`检测到将草稿 Release 正式对外发布 (${upperMethod} /${ep})，请确认后执行。`);
    }
  }

  return ALLOW;
}

function checkTokenExfiltration(cmdText, policy) {
  if (!policy.blockTokenExfiltration) return null;

  if (/\bgh(?:\.exe)?\b[^\n;|&]*\bauth\s+token\b/i.test(cmdText)) {
    return deny("禁止直接打印或导出 `gh auth token` 明文令牌到命令行输出。");
  }
  if (/\bgh(?:\.exe)?\b[^\n;|&]*\bauth\s+status\b[^\n;|&]*(?:--show-token|-t\b)/i.test(cmdText)) {
    return deny("禁止在 `gh auth status` 中使用 `--show-token` / `-t` 暴露明文令牌。");
  }
  if (/\b(?:git(?:\.exe)?\s+credential\s+fill|gh(?:\.exe)?\b[^\n;|&]*\bauth\s+git-credential)\b/i.test(cmdText)) {
    return deny("禁止直接调用凭据填充命令导出 GitHub 凭据。");
  }
  if (/(?:(?:\bgh|github\s+cli)[/\\]hosts\.yml\b|mcp_oauth_tokens\.json)/i.test(cmdText)) {
    return deny("禁止读取存储明文 OAuth 令牌的凭据文件（gh hosts.yml / mcp_oauth_tokens.json）。");
  }
  if (
    /(?:\$env:|\$\{?|%|process\.env(?:\.|\[['"]?)|os\.environ(?:\.get\s*\(\s*['"]|\[['"])|GetEnvironmentVariable\s*\(\s*['"])(?:GH_TOKEN|GITHUB_TOKEN|GITHUB_PERSONAL_ACCESS_TOKEN|AGY_GITHUB_TOKEN)\b/i.test(cmdText) ||
    (/(?:\b(?:echo|Write-Output|Write-Host|print|printf|cat|Get-Content|type|gc|Out-String|printenv|env|Get-ChildItem\s+Env:)\b|console\.log\s*\()/i.test(cmdText) &&
      /(?:GH_TOKEN|GITHUB_TOKEN|GITHUB_PERSONAL_ACCESS_TOKEN|AGY_GITHUB_TOKEN)/i.test(cmdText))
  ) {
    return deny("禁止将 GitHub Token 环境变量输出或读取到终端上下文。");
  }
  return null;
}

function parseGhApiCommand(tokens) {
  // tokens[0] is gh, tokens[1] is api
  let method = "";
  let endpoint = "";
  const fields = [];
  let hasInput = false;

  for (let i = 2; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "-X" || t === "--method") {
      method = (tokens[++i] || "").toUpperCase();
    } else if (/^-X[A-Za-z]+$/.test(t)) {
      method = t.slice(2).toUpperCase();
    } else if (t.startsWith("--method=")) {
      method = t.slice("--method=".length).toUpperCase();
    } else if (t === "-f" || t === "--raw-field" || t === "-F" || t === "--field") {
      fields.push(tokens[++i] || "");
    } else if (t === "--input") {
      hasInput = true;
      i++;
    } else if (
      t === "-H" ||
      t === "--header" ||
      t === "-q" ||
      t === "--jq" ||
      t === "-t" ||
      t === "--template" ||
      t === "--hostname" ||
      t === "--cache" ||
      t === "--preview"
    ) {
      i++;
    } else if (t.startsWith("-")) {
      continue;
    } else if (!endpoint) {
      endpoint = t;
    }
  }

  if (!method) {
    method = fields.length > 0 || hasInput ? "POST" : "GET";
  }
  const bodyObj = {};
  let graphqlText = "";
  for (const f of fields) {
    const eq = f.indexOf("=");
    if (eq > 0) {
      const k = f.slice(0, eq);
      const v = f.slice(eq + 1);
      if (k === "query") graphqlText = v;
      else bodyObj[k] = v === "true" ? true : v === "false" ? false : v;
    }
  }
  return {
    method,
    endpoint,
    body: Object.keys(bodyObj).length > 0 ? bodyObj : null,
    bodyText: fields.join(" "),
    graphqlText,
  };
}

function evaluateGhSegment(tokens, policy) {
  const sub = (tokens[1] || "").toLowerCase();
  const action = (tokens[2] || "").toLowerCase();

  if (sub === "api") {
    return evaluateApiCall(parseGhApiCommand(tokens), policy);
  }

  if (sub === "repo") {
    if ((action === "delete" || action === "archive" || action === "unarchive" || action === "rename" || action === "transfer") && policy.confirmRepoDeleteOrTransfer) {
      return forceAsk(`检测到高危仓库操作 \`gh repo ${action}\`，请确认后执行。`);
    }
    if (action === "edit") {
      const hasVis = tokens.some((t) => /^--visibility(=|$)/i.test(t));
      const hasMeta = tokens.some((t) => /^--(default-branch|template)/i.test(t));
      if (hasVis && policy.confirmRepoVisibilityChange) {
        return forceAsk("检测到修改仓库可见性 (`gh repo edit --visibility`)，请确认后执行。");
      }
      if (hasMeta && policy.confirmRepoDeleteOrTransfer) {
        return forceAsk("检测到修改仓库默认分支或模板属性 (`gh repo edit`)，请确认后执行。");
      }
    }
    return ALLOW;
  }

  if (sub === "pr" && action === "merge" && policy.confirmPullRequestMerge) {
    return forceAsk("检测到合并 Pull Request (`gh pr merge`)，请确认后执行。");
  }

  if (sub === "release") {
    if (action === "delete" && policy.confirmPublicRelease) {
      return forceAsk("检测到删除 Release (`gh release delete`)，请确认后执行。");
    }
    if (action === "create") {
      const isDraft = tokens.some((t) => t === "--draft" || t === "-d");
      if (!isDraft && policy.confirmPublicRelease) {
        return forceAsk("检测到发布正式非草稿 Release (`gh release create`)，请确认后执行。");
      }
    }
    return ALLOW;
  }

  if (["secret", "variable", "ssh-key", "gpg-key", "deploy-key"].includes(sub)) {
    if (["set", "delete", "remove", "add"].includes(action) && policy.confirmSecretsAndSecurity) {
      return forceAsk(`检测到修改 GitHub 密钥/变量配置 (\`gh ${sub} ${action}\`)，请确认后执行。`);
    }
    return ALLOW;
  }

  if (sub === "ruleset" && ["delete", "update", "create"].includes(action) && policy.confirmSecretsAndSecurity) {
    return forceAsk(`检测到修改仓库 Ruleset (\`gh ruleset ${action}\`)，请确认后执行。`);
  }

  if (
    (sub === "webhook" || sub === "environment") &&
    ["delete", "create", "edit", "update"].includes(action) &&
    policy.confirmSecretsAndSecurity
  ) {
    return forceAsk(`检测到修改仓库 ${sub} 配置 (\`gh ${sub} ${action}\`)，请确认后执行。`);
  }

  return ALLOW;
}

function evaluateGitSegment(tokens, cwd, policy) {
  let effectiveCwd = cwd || "";
  let idx = 1;
  while (idx < tokens.length && tokens[idx].startsWith("-")) {
    const opt = tokens[idx];
    if (opt === "-C" || opt === "-c" || opt === "--git-dir" || opt === "--work-tree") {
      const val = tokens[idx + 1] || "";
      if (opt === "-C" && val) {
        effectiveCwd = effectiveCwd ? path.resolve(effectiveCwd, val) : path.resolve(val);
      }
      idx += 2;
      continue;
    }
    idx++;
  }

  const sub = (tokens[idx] || "").toLowerCase();
  if (sub !== "push") return ALLOW;

  const pushArgs = tokens.slice(idx + 1);
  const positionals = [];

  for (let i = 0; i < pushArgs.length; i++) {
    const a = pushArgs[i];
    if (
      (a === "-f" ||
        a === "--force" ||
        a.startsWith("--force-with-lease") ||
        a === "--force-if-includes" ||
        a === "--delete" ||
        a === "-d" ||
        (!a.startsWith("--") && /^-[A-Za-z]*[fd][A-Za-z]*$/.test(a)) ||
        a === "--mirror" ||
        a === "--prune") &&
      policy.confirmForcePushAndRefDelete
    ) {
      return forceAsk(`检测到高危 Git 推送参数 (\`git push ${a}\`)，可能覆盖历史或删除远端引用，请确认！`);
    }
    if ((a === "--all" || a === "--branches") && policy.confirmProtectedBranchWrite) {
      return forceAsk(`检测到全分支 Git 推送参数 (\`git push ${a}\`)，可能直接覆盖受保护分支，请确认后执行。`);
    }
    if (a === "-o" || a === "--push-option" || a === "--repo" || a === "--receive-pack" || a === "--exec") {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    positionals.push(a);
  }

  // positionals[0] is typically remote (e.g. origin) unless it's a refspec with ':' or only URL
  const refspecs = positionals.slice(1);
  if (refspecs.length === 0) {
    // Bare `git push` or `git push origin` pushes current branch
    const currentBranch = getCurrentGitBranch(effectiveCwd);
    if (currentBranch && isProtectedBranch(currentBranch, policy) && policy.confirmProtectedBranchWrite) {
      return forceAsk(`检测到向受保护分支 '${currentBranch}' 执行直接推送 (\`git push\`)，请确认后执行。`);
    }
    return ALLOW;
  }

  for (const ref of refspecs) {
    if (ref.startsWith("+") && policy.confirmForcePushAndRefDelete) {
      return forceAsk(`检测到强制 refspec 推送 (\`${ref}\`)，可能覆盖远端历史，请确认！`);
    }
    if (ref.startsWith(":") && policy.confirmForcePushAndRefDelete) {
      return forceAsk(`检测到删除远端分支/Tag (\`git push ${ref}\`)，请确认后执行。`);
    }
    const colon = ref.indexOf(":");
    const dst = colon >= 0 ? ref.slice(colon + 1) : ref;
    const cleanDst = normalizeBranchName(dst);
    if (cleanDst === "HEAD") {
      const currentBranch = getCurrentGitBranch(effectiveCwd);
      if (currentBranch && isProtectedBranch(currentBranch, policy) && policy.confirmProtectedBranchWrite) {
        return forceAsk(`检测到向受保护分支 '${currentBranch}' 推送 (${ref})，请确认后执行。`);
      }
    } else if (isProtectedBranch(cleanDst, policy) && policy.confirmProtectedBranchWrite) {
      return forceAsk(`检测到直接向受保护分支 '${cleanDst}' 推送 (${ref})，请确认后执行。`);
    }
  }

  return ALLOW;
}

function evaluateBridgeCliSegment(tokens, policy) {
  const cliIdx = tokens.indexOf("--cli");
  if (cliIdx < 0) return ALLOW;
  const cmd = (tokens[cliIdx + 1] || "").toLowerCase();
  if (cmd === "doctor") return ALLOW;
  if (cmd === "api") {
    const arg1 = tokens[cliIdx + 2] || "GET";
    const maybeMethod = /^(GET|POST|PATCH|PUT|DELETE|HEAD)$/i.test(arg1) ? arg1.toUpperCase() : "GET";
    const endpoint = /^(GET|POST|PATCH|PUT|DELETE|HEAD)$/i.test(arg1) ? (tokens[cliIdx + 3] || "") : arg1;
    const bodyText = /^(GET|POST|PATCH|PUT|DELETE|HEAD)$/i.test(arg1) ? (tokens[cliIdx + 4] || "") : (tokens[cliIdx + 3] || "");
    return evaluateApiCall({ method: maybeMethod, endpoint, bodyText }, policy);
  }
  if (cmd === "graphql") {
    const query = tokens[cliIdx + 2] || "";
    const vars = tokens[cliIdx + 3] || "";
    return evaluateApiCall({ method: "POST", endpoint: "graphql", graphqlText: query, bodyText: vars }, policy);
  }
  return ALLOW;
}

function evaluateRawHttpSegment(seg, policy) {
  if (!/api\.github\.com|api\.githubcopilot\.com/i.test(seg)) return ALLOW;
  let method = "GET";
  const mMatch = /(?:-X|--request|-Method)\s*['"]?(GET|POST|PATCH|PUT|DELETE|HEAD)['"]?/i.exec(seg);
  if (mMatch) {
    method = mMatch[1].toUpperCase();
  } else if (/(?:-d|--data|--data-raw|-Body)\b/i.test(seg)) {
    method = "POST";
  }
  const urlMatch = /https?:\/\/api\.github\.com([^\s'"`]+)/i.exec(seg);
  const endpoint = urlMatch ? urlMatch[1] : "";
  return evaluateApiCall({ method, endpoint, bodyText: seg }, policy);
}

const SHELL_WRAPPERS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "wsl",
  "wsl.exe",
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
]);

function extractSubshellCommands(cmdText) {
  const out = [];
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < cmdText.length; i++) {
    const ch = cmdText[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === "\\" && inDouble && i + 1 < cmdText.length) {
      i++;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = true;
      continue;
    }

    if (ch === "$" && cmdText[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      let subSingle = false;
      let subDouble = false;
      while (j < cmdText.length && depth > 0) {
        const sc = cmdText[j];
        if (subSingle) {
          if (sc === "'") subSingle = false;
        } else if (sc === '"' && !subSingle) {
          subDouble = !subDouble;
        } else if (sc === "'" && !subDouble) {
          subSingle = true;
        } else if (!subDouble && sc === "(") {
          depth++;
        } else if (!subDouble && sc === ")") {
          depth--;
          if (depth === 0) break;
        }
        j++;
      }
      if (depth === 0) {
        const inner = cmdText.slice(i + 2, j).trim();
        if (inner) out.push(inner);
      }
      continue;
    }

    if (ch === "`") {
      // Skip PowerShell escape sequences like `n, `t, `r, `", `$
      const nextCh = cmdText[i + 1] || "";
      if (/^[nrtabfv0"'`$]$/.test(nextCh) && (!cmdText[i + 2] || !/[A-Za-z0-9_.\s-]/.test(cmdText[i + 2]))) {
        i++;
        continue;
      }
      const closeIdx = cmdText.indexOf("`", i + 1);
      if (closeIdx > i + 1) {
        const inner = cmdText.slice(i + 1, closeIdx).trim();
        if (/\s/.test(inner) && /^[A-Za-z0-9_./\\$(]/.test(inner)) {
          out.push(inner);
        }
        i = closeIdx;
      }
    }
  }
  return out;
}

function decodePsEncodedCommand(rawB64) {
  const clean = String(rawB64 || "").trim();
  if (!clean || !/^[A-Za-z0-9+/=]+$/.test(clean)) return null;
  try {
    const buf = Buffer.from(clean, "base64");
    if (buf.length < 2 || buf.length % 2 !== 0) return null;
    const text = buf.toString("utf16le").replace(/\u0000+$/, "").trim();
    if (!text || /[\x00-\x08\x0e-\x1f]/.test(text)) return null;
    return text;
  } catch {
    return null;
  }
}

function unwrapShellWrapper(cleanTokens, cwd, policy, depth) {
  const exe = path.basename(cleanTokens[0] || "").toLowerCase();
  if (!SHELL_WRAPPERS.has(exe)) return ALLOW;

  for (let i = 1; i < cleanTokens.length; i++) {
    const t = cleanTokens[i];
    if (/^-e(?:nc(?:odedcommand)?|c)$/i.test(t)) {
      const encoded = cleanTokens[i + 1] || "";
      const decoded = decodePsEncodedCommand(encoded);
      if (!decoded) {
        return forceAsk(`检测到无法解码的 PowerShell EncodedCommand (${exe})，请确认后执行。`);
      }
      return evaluateShellCommand(decoded, cwd, policy, depth + 1);
    }
    if (/^(?:-c|\/c|\/k|-command)$/i.test(t)) {
      const rest = cleanTokens.slice(i + 1);
      if (rest.length === 0) return ALLOW;
      const innerCmd =
        rest.length === 1
          ? rest[0]
          : rest.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ");
      return evaluateShellCommand(innerCmd, cwd, policy, depth + 1);
    }
  }
  return ALLOW;
}

export function evaluateShellCommand(cmdText, cwd, policy, depth = 0) {
  if (!cmdText || typeof cmdText !== "string") return ALLOW;
  if (depth > 5) {
    return forceAsk("检测到多层嵌套 Shell 包装命令，请确认安全性后执行。");
  }

  const exfil = checkTokenExfiltration(cmdText, policy);
  if (exfil) return exfil;

  for (const subCmd of extractSubshellCommands(cmdText)) {
    const subRes = evaluateShellCommand(subCmd, cwd, policy, depth + 1);
    if (isBlockedOrAsked(subRes)) return subRes;
  }

  const segments = splitCommandSegments(cmdText);
  for (const seg of segments) {
    const tokens = tokenizeSegment(seg);
    if (tokens.length === 0) continue;

    // Strip leading PowerShell call operator `&` and env assignments `FOO=bar`
    let startIdx = 0;
    while (startIdx < tokens.length) {
      const t = tokens[startIdx];
      if (t === "&" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
        startIdx++;
        continue;
      }
      break;
    }
    const cleanTokens = tokens.slice(startIdx);
    if (cleanTokens.length === 0) continue;

    const exe = path.basename(cleanTokens[0]).toLowerCase();
    if (SHELL_WRAPPERS.has(exe)) {
      const wrapRes = unwrapShellWrapper(cleanTokens, cwd, policy, depth);
      if (isBlockedOrAsked(wrapRes)) return wrapRes;
    } else if (exe === "gh" || exe === "gh.exe") {
      const res = evaluateGhSegment(cleanTokens, policy);
      if (isBlockedOrAsked(res)) return res;
    } else if (exe === "git" || exe === "git.exe") {
      const res = evaluateGitSegment(cleanTokens, cwd, policy);
      if (isBlockedOrAsked(res)) return res;
    } else if (cleanTokens.includes("--cli") && /mcp-server\.mjs/i.test(seg)) {
      const res = evaluateBridgeCliSegment(cleanTokens, policy);
      if (isBlockedOrAsked(res)) return res;
    }

    const rawRes = evaluateRawHttpSegment(seg, policy);
    if (isBlockedOrAsked(rawRes)) return rawRes;
  }

  return ALLOW;
}

function evaluateMcpTool(subTool, toolArgs, policy) {
  if (!subTool) return ALLOW;
  const tool = String(subTool).trim().toLowerCase();

  if (tool === "github_doctor") {
    return ALLOW;
  }

  if (tool === "github_api") {
    return evaluateApiCall(
      {
        method: toolArgs.method,
        endpoint: toolArgs.endpoint,
        body: toolArgs.body,
        graphqlText: toolArgs.graphql,
      },
      policy
    );
  }

  if (tool === "merge_pull_request" && policy.confirmPullRequestMerge) {
    return forceAsk("检测到合并 Pull Request (`merge_pull_request`)，请确认后执行。");
  }

  if (tool === "delete_file") {
    return forceAsk("检测到删除远端仓库文件 (`delete_file`)，请确认后执行。");
  }

  if (tool === "create_or_update_file" || tool === "push_files") {
    const branch = String(toolArgs.branch || "").trim();
    if (!branch && policy.confirmProtectedBranchWrite) {
      return forceAsk(`检测到 \`${tool}\` 未指定特性分支（将直接写入默认分支），请确认后执行。`);
    }
    if (branch && isProtectedBranch(branch, policy) && policy.confirmProtectedBranchWrite) {
      return forceAsk(`检测到 \`${tool}\` 直接写入受保护分支 '${branch}'，请确认后执行。`);
    }
    return ALLOW;
  }

  if (
    ["delete_branch", "delete_repository", "transfer_repository", "archive_repository"].includes(tool) &&
    policy.confirmRepoDeleteOrTransfer
  ) {
    return forceAsk(`检测到高危操作 (\`${tool}\`)，请确认后执行。`);
  }

  if (tool === "create_repository" && toolArgs.private !== true && policy.confirmRepoVisibilityChange) {
    return forceAsk("检测到创建公开（Public）GitHub 仓库 (`create_repository` 未设 `private: true`)，请确认可见性后执行。");
  }

  if (tool === "update_repository" && policy.confirmRepoVisibilityChange) {
    return forceAsk("检测到修改仓库配置 (`update_repository`)，请确认后执行。");
  }

  if (tool === "delete_release" && policy.confirmPublicRelease) {
    return forceAsk("检测到删除 Release (`delete_release`)，请确认后执行。");
  }

  if (tool === "create_release" && toolArgs.draft !== true && policy.confirmPublicRelease) {
    return forceAsk("检测到发布正式非草稿 Release (`create_release`)，请确认后执行。");
  }

  if (
    ["update_branch_protection", "delete_branch_protection", "create_or_update_secret", "delete_secret"].includes(tool) &&
    policy.confirmSecretsAndSecurity
  ) {
    return forceAsk(`检测到修改安全或分支保护配置 (\`${tool}\`)，请确认后执行。`);
  }

  return ALLOW;
}

function evaluateApplyEditsVerify(verify, fallbackCwd, policy) {
  const verifyCmd =
    typeof verify === "string"
      ? verify
      : typeof verify?.command === "string"
        ? verify.command
        : "";
  if (!verifyCmd.trim()) return ALLOW;
  const verifyCwd =
    verify && typeof verify === "object" && typeof verify.cwd === "string" && verify.cwd.trim()
      ? verify.cwd.trim()
      : fallbackCwd;
  return evaluateShellCommand(verifyCmd, verifyCwd, policy);
}

export function evaluateHookPayload(payload, policyOverride = null) {
  const policy = loadPolicy(policyOverride);
  const rawName = String(payload?.toolCall?.name || payload?.tool_name || "").trim();
  const rawArgs = parseArgsObject(payload?.toolCall?.args ?? payload?.tool_input);
  const cwd = String(payload?.cwd || "").trim();

  if (rawName === "run_command") {
    const cmdLine = String(rawArgs.CommandLine ?? rawArgs.commandLine ?? "");
    return evaluateShellCommand(cmdLine, cwd, policy);
  }

  if (rawName === FAST_RUN_CHECKS_TOOL) {
    const list = Array.isArray(rawArgs.commands) ? rawArgs.commands : [];
    const baseCwd = String(rawArgs.cwd || cwd);
    for (const item of list) {
      const cmd = String(item?.command || "");
      const res = evaluateShellCommand(cmd, String(item?.cwd || baseCwd), policy);
      if (isBlockedOrAsked(res)) return res;
    }
    return ALLOW;
  }

  if (rawName === FAST_APPLY_EDITS_TOOL) {
    return evaluateApplyEditsVerify(rawArgs.verify, String(rawArgs.cwd || cwd), policy);
  }

  if (rawName.startsWith(GITHUB_MCP_PREFIX)) {
    const subTool = rawName.slice(GITHUB_MCP_PREFIX.length);
    return evaluateMcpTool(subTool, rawArgs, policy);
  }

  if (rawName === "call_mcp_tool") {
    const serverName = String(rawArgs.ServerName ?? rawArgs.serverName ?? "").trim();
    const toolName = String(rawArgs.ToolName ?? rawArgs.toolName ?? "").trim();
    const toolArgs = parseArgsObject(rawArgs.Arguments ?? rawArgs.arguments);

    if (serverName === GITHUB_SERVER_NAME) {
      return evaluateMcpTool(toolName, toolArgs, policy);
    }
    if (serverName === FAST_SERVER_NAME && toolName === "run_checks") {
      const list = Array.isArray(toolArgs.commands) ? toolArgs.commands : [];
      const baseCwd = String(toolArgs.cwd || cwd);
      for (const item of list) {
        const res = evaluateShellCommand(String(item?.command || ""), String(item?.cwd || baseCwd), policy);
        if (isBlockedOrAsked(res)) return res;
      }
    }
    if (serverName === FAST_SERVER_NAME && toolName === "apply_edits") {
      return evaluateApplyEditsVerify(toolArgs.verify, String(toolArgs.cwd || cwd), policy);
    }
  }

  return ALLOW;
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw.trim()) {
      process.stdout.write(JSON.stringify(ALLOW));
      return;
    }
    const payload = JSON.parse(raw);
    const decision = evaluateHookPayload(payload);
    process.stdout.write(JSON.stringify(decision));
  } catch {
    process.stdout.write(JSON.stringify(ALLOW));
  }
}

if (!process.env.AGY_GITHUB_GUARD_TEST) {
  void main();
}
