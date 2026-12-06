#!/usr/bin/env node
// agy-github MCP Bridge & Sandbox-Safe GitHub API Server
// - Proxies GitHub's official remote MCP (https://api.githubcopilot.com/mcp/)
//   using short-lived in-memory tokens read from `gh auth token` (zero plaintext stored).
// - Provides local tools: `github_doctor` and `github_api` (REST v3 + GraphQL v4)
//   using Node fetch (natively trusts Antigravity Windows sandbox NODE_EXTRA_CA_CERTS).
// - Supports `--cli` mode (`doctor`, `api`, `graphql`) for direct/swarm invocations.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getHomeDir, loadPolicy, loadUserPolicyOverrides } from "./policy.mjs";

const SERVER_NAME = "agy-github";
const SERVER_VERSION = "0.1.0";
const DEFAULT_REMOTE_MCP_URL = "https://api.githubcopilot.com/mcp/";
const DEFAULT_GITHUB_API_URL = "https://api.github.com";
const DEFAULT_MAX_OUTPUT_BYTES = 65_536;
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const TOKEN_TTL_MS = 60_000;

let tokenCache = { value: null, source: "none", fetchedAt: 0 };
let upstreamSessionId = null;
let upstreamInitialized = false;
let upstreamTools = [];
let upstreamError = null;
let lastClientUsesContentLength = false;

function getGitHubApiBaseUrl() {
  const raw = (process.env.AGY_GITHUB_API_URL || DEFAULT_GITHUB_API_URL).trim().replace(/\/+$/, "");
  return assertAllowedUpstreamUrl(raw, "api").toString().replace(/\/+$/, "");
}

export function redactSecrets(text) {
  let out = String(text ?? "");
  if (tokenCache.value && tokenCache.value.length >= 8) {
    out = out.split(tokenCache.value).join("[REDACTED_TOKEN]");
  }
  return out
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, "[REDACTED_TOKEN]")
    .replace(/(Authorization:\s*Bearer\s+)[^\s"',]+/gi, "$1[REDACTED_TOKEN]");
}

export function assertAllowedUpstreamUrl(rawUrl, kind = "api") {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`Invalid ${kind} URL.`);
  }
  const allowLoopback = process.env.AGY_GITHUB_ALLOW_LOOPBACK_TEST === "1";
  const isLoopback =
    allowLoopback &&
    u.protocol === "http:" &&
    (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  if (isLoopback) return u;

  if (u.protocol !== "https:") {
    throw new Error(`Refused non-HTTPS ${kind} URL (${u.protocol}).`);
  }
  if (kind === "mcp") {
    if (u.hostname !== "api.githubcopilot.com") {
      throw new Error(`Refused untrusted remote MCP host: ${u.hostname}`);
    }
    return u;
  }
  if (u.hostname !== "api.github.com") {
    throw new Error(`Refused non-GitHub API host: ${u.hostname}`);
  }
  return u;
}

async function safeAuthenticatedFetch(rawUrl, init, kind = "api", maxRedirects = 3) {
  let currentUrl = assertAllowedUpstreamUrl(rawUrl, kind).toString();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetch(currentUrl, {
      ...init,
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return res;
      const nextUrl = new URL(loc, currentUrl).toString();
      assertAllowedUpstreamUrl(nextUrl, kind);
      currentUrl = nextUrl;
      continue;
    }
    return res;
  }
  throw new Error(`Too many redirects (${maxRedirects}) calling ${kind}.`);
}

function resolveMaxOutputBytes() {
  const settings = loadUserPolicyOverrides();
  const raw = Number(process.env.AGY_GITHUB_MAX_BYTES || settings.maxOutputBytes);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_MAX_OUTPUT_BYTES;
  return Math.max(4096, Math.min(524_288, Math.trunc(raw)));
}

export function boundUtf8Text(text, maxBytes = resolveMaxOutputBytes()) {
  if (typeof text !== "string") return text;
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const notice = `\n... [truncated to ${maxBytes} UTF-8 bytes; narrow query/per_page or raise maxOutputBytes]`;
  const budget = Math.max(256, maxBytes - Buffer.byteLength(notice, "utf8"));
  const buf = Buffer.from(text, "utf8");
  let end = Math.min(budget, buf.length);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end--;
  }
  return buf.subarray(0, end).toString("utf8") + notice;
}

function boundMcpResult(result) {
  if (!result || typeof result !== "object") return result;
  if (!Array.isArray(result.content)) return result;
  const maxBytes = resolveMaxOutputBytes();
  return {
    ...result,
    content: result.content.map((item) =>
      item && item.type === "text" && typeof item.text === "string"
        ? { ...item, text: boundUtf8Text(item.text, maxBytes) }
        : item
    ),
  };
}

function isExecutableFile(filePath) {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function findGhBinary() {
  const envPath = process.env.GH_PATH?.trim();
  if (envPath) {
    return isExecutableFile(envPath) ? envPath : null;
  }

  const pathEnv = process.env.PATH || process.env.Path || "";
  const sep = process.platform === "win32" ? ";" : ":";
  const names = process.platform === "win32" ? ["gh.exe", "gh.cmd", "gh"] : ["gh"];
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      if (isExecutableFile(full)) return full;
    }
  }

  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(getHomeDir(), "AppData", "Local");
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const candidates = [
      path.join(pf, "GitHub CLI", "gh.exe"),
      path.join(pf, "GitHub CLI", "bin", "gh.exe"),
      path.join(pf86, "GitHub CLI", "gh.exe"),
      path.join(localApp, "Programs", "GitHub CLI", "bin", "gh.exe"),
      path.join(localApp, "Programs", "GitHub CLI", "gh.exe"),
    ];
    for (const p of candidates) {
      if (isExecutableFile(p)) return p;
    }
  } else {
    const candidates = [
      "/opt/homebrew/bin/gh",
      "/usr/local/bin/gh",
      "/usr/bin/gh",
      "/snap/bin/gh",
      path.join(getHomeDir(), ".local", "bin", "gh"),
    ];
    for (const p of candidates) {
      if (isExecutableFile(p)) return p;
    }
  }
  return null;
}

export function findGitBinary() {
  const envPath = process.env.GIT_PATH?.trim();
  if (envPath) {
    return isExecutableFile(envPath) ? envPath : null;
  }

  const pathEnv = process.env.PATH || process.env.Path || "";
  const sep = process.platform === "win32" ? ";" : ":";
  const names = process.platform === "win32" ? ["git.exe", "git.cmd", "git"] : ["git"];
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      if (isExecutableFile(full)) return full;
    }
  }

  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(getHomeDir(), "AppData", "Local");
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    for (const p of [
      path.join(pf, "Git", "cmd", "git.exe"),
      path.join(pf, "Git", "bin", "git.exe"),
      path.join(pf86, "Git", "cmd", "git.exe"),
      path.join(localApp, "Programs", "Git", "cmd", "git.exe"),
    ]) {
      if (isExecutableFile(p)) return p;
    }
  } else {
    for (const p of ["/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git"]) {
      if (isExecutableFile(p)) return p;
    }
  }
  return null;
}

function readGitCredentialHelpers() {
  const home = getHomeDir();
  const gitBin = findGitBinary();
  if (gitBin) {
    try {
      const out = execFileSync(gitBin, ["config", "--global", "--get-regexp", "^credential\\."], {
        timeout: 3000,
        windowsHide: true,
        encoding: "utf8",
        env: { ...process.env, HOME: home, USERPROFILE: home },
        stdio: ["ignore", "pipe", "pipe"],
      })
        .trim()
        .split(/\r?\n/)
        .filter(Boolean);
      if (out.length > 0) return out;
    } catch {
      // Fall back to reading ~/.gitconfig directly
    }
  }

  try {
    const gitConfigPath = path.join(home, ".gitconfig");
    if (!fs.existsSync(gitConfigPath)) return [];
    const lines = fs.readFileSync(gitConfigPath, "utf8").split(/\r?\n/);
    const entries = [];
    let currentSection = "";
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith(";")) continue;
      const secMatch = /^\[([^\]]+)\]$/.exec(line);
      if (secMatch) {
        const sec = secMatch[1].trim();
        const subMatch = /^credential\s+"([^"]+)"$/i.exec(sec);
        currentSection = subMatch ? `credential.${subMatch[1]}` : /^credential$/i.test(sec) ? "credential" : "";
        continue;
      }
      if (currentSection) {
        const kv = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
        if (kv) {
          entries.push(`${currentSection}.${kv[1]} ${kv[2].trim()}`);
        }
      }
    }
    return entries;
  } catch {
    return [];
  }
}

function resolveGitHubToken(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && tokenCache.value && now - tokenCache.fetchedAt < TOKEN_TTL_MS) {
    return tokenCache;
  }

  const ghBin = findGhBinary();
  if (ghBin) {
    try {
      const tok = execFileSync(ghBin, ["auth", "token"], {
        timeout: 3000,
        windowsHide: true,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      if (tok) {
        tokenCache = { value: tok, source: "gh-cli", fetchedAt: now };
        return tokenCache;
      }
    } catch {
      // Fall through to env vars
    }
  }

  for (const envName of ["AGY_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_PERSONAL_ACCESS_TOKEN", "GITHUB_TOKEN"]) {
    const val = process.env[envName]?.trim();
    if (val) {
      tokenCache = { value: val, source: `env:${envName}`, fetchedAt: now };
      return tokenCache;
    }
  }

  tokenCache = { value: null, source: "none", fetchedAt: now };
  return tokenCache;
}

function maskToken(token) {
  if (!token) return null;
  if (token.length <= 10) return "****";
  return `${token.slice(0, 4)}****${token.slice(-4)}`;
}

function getRemoteMcpUrl() {
  const raw = (process.env.AGY_GITHUB_MCP_URL || DEFAULT_REMOTE_MCP_URL).trim();
  return assertAllowedUpstreamUrl(raw, "mcp").toString();
}

function parseSseOrJson(contentType, rawText) {
  const ct = String(contentType || "").toLowerCase();
  if (!rawText || !rawText.trim()) return null;

  if (ct.includes("text/event-stream") || /^event:|^data:/m.test(rawText.trimStart())) {
    const messages = [];
    const blocks = rawText.split(/\r?\n\r?\n/);
    for (const block of blocks) {
      const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length > 0) {
        const joined = dataLines.join("\n").trim();
        if (joined && joined !== "[DONE]") {
          try {
            messages.push(JSON.parse(joined));
          } catch {
            // ignore non-json SSE data
          }
        }
      }
    }
    if (messages.length === 0) return null;
    // Prefer response object matching result/error
    return messages.find((m) => "result" in m || "error" in m) || messages[messages.length - 1];
  }

  return JSON.parse(rawText);
}

async function postUpstreamMcp(payload, token, extraHeaders = {}) {
  const url = getRemoteMcpUrl();
  const settings = loadUserPolicyOverrides();
  const toolsets = (process.env.AGY_GITHUB_TOOLSETS || settings.toolsets || "").trim();

  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": `${SERVER_NAME}/${SERVER_VERSION}`,
    ...extraHeaders,
  };
  if (toolsets) {
    headers["X-MCP-Toolsets"] = toolsets;
  }
  if (upstreamSessionId) {
    headers["Mcp-Session-Id"] = upstreamSessionId;
  }

  const res = await safeAuthenticatedFetch(
    url,
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45_000),
    },
    "mcp"
  );

  const newSessionId = res.headers.get("mcp-session-id");
  if (newSessionId) {
    upstreamSessionId = newSessionId;
  }

  const text = await res.text();
  if (!res.ok) {
    const err = new Error(redactSecrets(`Upstream MCP HTTP ${res.status}: ${text.slice(0, 300)}`));
    err.status = res.status;
    throw err;
  }

  if (!text.trim()) return null;
  const msg = parseSseOrJson(res.headers.get("content-type"), text);
  if (msg && msg.error) {
    const err = new Error(redactSecrets(msg.error.message || JSON.stringify(msg.error)));
    err.rpcCode = msg.error.code;
    throw err;
  }
  return msg ? msg.result : null;
}

async function ensureUpstreamConnected(forceRefresh = false) {
  const { value: token } = resolveGitHubToken(forceRefresh);
  if (!token) {
    upstreamInitialized = false;
    upstreamTools = [];
    upstreamSessionId = null;
    upstreamError = "Not authenticated yet (no token from gh CLI or env).";
    return false;
  }

  if (!forceRefresh && upstreamInitialized && upstreamTools.length > 0) {
    return true;
  }

  try {
    upstreamSessionId = null;
    await postUpstreamMcp(
      {
        jsonrpc: "2.0",
        id: "init-1",
        method: "initialize",
        params: {
          protocolVersion: DEFAULT_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      },
      token
    );

    try {
      await postUpstreamMcp(
        {
          jsonrpc: "2.0",
          method: "notifications/initialized",
        },
        token
      );
    } catch {
      // Some stateless HTTP MCP servers return 202/204 or ignore initialized notification
    }

    const listResult = await postUpstreamMcp(
      {
        jsonrpc: "2.0",
        id: "tools-1",
        method: "tools/list",
        params: {},
      },
      token
    );

    upstreamTools = Array.isArray(listResult?.tools) ? listResult.tools : [];
    upstreamInitialized = true;
    upstreamError = null;
    return true;
  } catch (err) {
    upstreamInitialized = false;
    upstreamTools = [];
    upstreamSessionId = null;
    upstreamError = redactSecrets(err instanceof Error ? err.message : String(err));
    return false;
  }
}

async function callUpstreamTool(name, args) {
  const { value: token } = resolveGitHubToken(false);
  if (!token) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: "GitHub 尚未登录。请在终端运行 `gh auth login`（或插件目录下的 `login.ps1`）完成浏览器授权后再试。",
        },
      ],
    };
  }

  const def = upstreamTools.find((t) => t.name === name);
  const cleanArgs = { ...(args || {}) };
  if (
    "toolSummary" in cleanArgs &&
    !def?.inputSchema?.properties?.toolSummary
  ) {
    delete cleanArgs.toolSummary;
  }

  const runCall = async () =>
    postUpstreamMcp(
      {
        jsonrpc: "2.0",
        id: `call-${Date.now()}`,
        method: "tools/call",
        params: { name, arguments: cleanArgs },
      },
      token
    );

  try {
    const result = await runCall();
    return boundMcpResult(result || { content: [{ type: "text", text: "OK" }] });
  } catch (err) {
    // Retry once if session expired or token rotated
    if (err.status === 400 || err.status === 404 || err.status === 401) {
      const ok = await ensureUpstreamConnected(true);
      if (ok) {
        try {
          const retryRes = await runCall();
          return boundMcpResult(retryRes || { content: [{ type: "text", text: "OK" }] });
        } catch (retryErr) {
          return {
            isError: true,
            content: [{ type: "text", text: redactSecrets(`Upstream MCP error: ${retryErr.message}`) }],
          };
        }
      }
    }
    return {
      isError: true,
      content: [{ type: "text", text: redactSecrets(`Upstream MCP error: ${err.message}`) }],
    };
  }
}

async function callGitHubRestOrGraphql({
  method = "GET",
  endpoint = "",
  query = null,
  body = null,
  graphql = "",
  variables = null,
  paginate = false,
  maxPages = 5,
}) {
  const { value: token } = resolveGitHubToken(false);
  if (!token) {
    throw new Error(
      "GitHub 尚未登录。请先在用户的 PowerShell 窗口运行 login.ps1 或 `gh auth login` 完成浏览器授权。"
    );
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": `${SERVER_NAME}/${SERVER_VERSION}`,
  };

  const apiBaseUrl = getGitHubApiBaseUrl();

  if (graphql && graphql.trim()) {
    const res = await safeAuthenticatedFetch(
      `${apiBaseUrl}/graphql`,
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          query: graphql,
          variables: variables && typeof variables === "object" ? variables : undefined,
        }),
        signal: AbortSignal.timeout(30_000),
      },
      "api"
    );
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
      throw new Error(redactSecrets(`GitHub GraphQL HTTP ${res.status}: ${text.slice(0, 500)}`));
    }
    return {
      status: res.status,
      rateLimitRemaining: res.headers.get("x-ratelimit-remaining"),
      data: json,
    };
  }

  const upperMethod = String(method || "GET").toUpperCase();
  let ep = String(endpoint || "").trim();
  if (!ep) {
    throw new Error("Missing `endpoint` (or `graphql`) parameter.");
  }
  const baseUrl = /^https?:\/\//i.test(ep)
    ? ep
    : `${apiBaseUrl}/${ep.replace(/^\/+/, "")}`;

  const u = assertAllowedUpstreamUrl(baseUrl, "api");
  if (query && typeof query === "object") {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) {
        u.searchParams.set(k, String(v));
      }
    }
  }

  const fetchOne = async (targetUrl) => {
    const reqHeaders = { ...headers };
    let reqBody;
    if (body !== undefined && body !== null && upperMethod !== "GET" && upperMethod !== "HEAD") {
      reqHeaders["Content-Type"] = "application/json";
      reqBody = typeof body === "string" ? body : JSON.stringify(body);
    }
    const res = await safeAuthenticatedFetch(
      targetUrl,
      {
        method: upperMethod,
        headers: reqHeaders,
        body: reqBody,
        signal: AbortSignal.timeout(30_000),
      },
      "api"
    );
    const text = await res.text();
    let parsed = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // keep raw text
    }
    if (!res.ok) {
      throw new Error(
        redactSecrets(
          `GitHub REST ${upperMethod} ${targetUrl} -> HTTP ${res.status}: ${
            typeof parsed === "string" ? parsed.slice(0, 500) : JSON.stringify(parsed).slice(0, 500)
          }`
        )
      );
    }
    return { res, data: parsed };
  };

  if (!paginate || upperMethod !== "GET") {
    const { res, data } = await fetchOne(u.toString());
    return {
      status: res.status,
      rateLimitRemaining: res.headers.get("x-ratelimit-remaining"),
      data,
    };
  }

  const limitPages = Math.max(1, Math.min(20, Number(maxPages) || 5));
  let nextUrl = u.toString();
  const collected = [];
  let lastStatus = 200;
  let lastRemaining = null;

  for (let p = 0; p < limitPages && nextUrl; p++) {
    const { res, data } = await fetchOne(nextUrl);
    lastStatus = res.status;
    lastRemaining = res.headers.get("x-ratelimit-remaining");
    if (Array.isArray(data)) {
      collected.push(...data);
    } else {
      return { status: lastStatus, rateLimitRemaining: lastRemaining, data };
    }
    const link = res.headers.get("link") || "";
    const m = /<([^>]+)>;\s*rel="next"/i.exec(link);
    nextUrl = m ? m[1] : null;
  }

  return {
    status: lastStatus,
    rateLimitRemaining: lastRemaining,
    count: collected.length,
    data: collected,
  };
}

async function runDoctor({ refresh = false } = {}) {
  const ghBin = findGhBinary();
  let ghVersion = null;
  if (ghBin) {
    try {
      ghVersion = execFileSync(ghBin, ["--version"], {
        timeout: 3000,
        windowsHide: true,
        encoding: "utf8",
      })
        .split(/\r?\n/)[0]
        .trim();
    } catch {
      ghVersion = "installed (version check failed)";
    }
  }

  const gitCredentialHelper = readGitCredentialHelpers();

  const tokInfo = resolveGitHubToken(true);
  let user = null;
  let scopes = [];
  let rateLimit = null;
  let userApiError = null;

  if (tokInfo.value) {
    try {
      const res = await safeAuthenticatedFetch(
        `${getGitHubApiBaseUrl()}/user`,
        {
          headers: {
            Authorization: `Bearer ${tokInfo.value}`,
            Accept: "application/vnd.github+json",
            "User-Agent": `${SERVER_NAME}/${SERVER_VERSION}`,
          },
          signal: AbortSignal.timeout(15_000),
        },
        "api"
      );
      const scopesHdr = res.headers.get("x-oauth-scopes") || "";
      scopes = scopesHdr
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      rateLimit = {
        remaining: res.headers.get("x-ratelimit-remaining"),
        limit: res.headers.get("x-ratelimit-limit"),
        resetEpoch: res.headers.get("x-ratelimit-reset"),
      };
      if (res.ok) {
        const j = await res.json();
        user = {
          login: j.login,
          name: j.name,
          id: j.id,
          plan: j.plan?.name || null,
          public_repos: j.public_repos,
          total_private_repos: j.total_private_repos,
        };
      } else {
        userApiError = redactSecrets(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      }
    } catch (err) {
      userApiError = redactSecrets(err instanceof Error ? err.message : String(err));
    }
  }

  const prevCount = upstreamTools.length;
  const upstreamOk = tokInfo.value ? await ensureUpstreamConnected(Boolean(refresh || !upstreamInitialized)) : false;

  let remoteUrlLabel = DEFAULT_REMOTE_MCP_URL;
  try {
    remoteUrlLabel = getRemoteMcpUrl();
  } catch (err) {
    upstreamError = redactSecrets(err instanceof Error ? err.message : String(err));
  }

  const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const hooksOk =
    fs.existsSync(path.join(pluginRoot, "hooks.json")) &&
    fs.existsSync(path.join(pluginRoot, "scripts", "pre-tool-guard.mjs"));
  const loginHelper =
    process.platform === "win32"
      ? path.join(pluginRoot, "login.ps1")
      : path.join(pluginRoot, "login.sh");

  return {
    plugin: SERVER_NAME,
    version: SERVER_VERSION,
    ghCli: {
      installed: Boolean(ghBin),
      path: ghBin,
      version: ghVersion,
    },
    auth: {
      authenticated: Boolean(tokInfo.value && user),
      tokenSource: tokInfo.source,
      tokenPreview: maskToken(tokInfo.value),
      scopes,
      user,
      userApiError,
      rateLimit,
    },
    remoteMcp: {
      url: remoteUrlLabel,
      connected: upstreamOk,
      toolCount: upstreamTools.length,
      toolsLoadedNow: prevCount === 0 && upstreamTools.length > 0,
      error: upstreamError,
    },
    git: {
      credentialHelpers: gitCredentialHelper,
    },
    guardrails: {
      hooksPresent: hooksOk,
      effectivePolicy: loadPolicy(),
      userOverrides: loadUserPolicyOverrides(),
    },
    nextStepIfUnauthenticated: tokInfo.value
      ? null
      : `Run "${loginHelper}" (or \`gh auth login --web\`) to authenticate, then call github_doctor(refresh: true).`,
  };
}

const LOCAL_TOOLS = [
  {
    name: "github_doctor",
    description:
      "Diagnose GitHub CLI installation, active OAuth login/scopes, GitHub API quota, official remote MCP connectivity, git credential setup, and PreToolUse safety guardrails (never prints raw tokens).",
    inputSchema: {
      type: "object",
      properties: {
        refresh: {
          type: "boolean",
          description: "Force re-reading gh auth token and reconnecting official remote MCP.",
        },
        toolSummary: {
          type: "string",
          description: "Short 2-5 word summary of why this tool is called.",
        },
      },
    },
  },
  {
    name: "github_api",
    description:
      "Call any GitHub REST API v3 endpoint or GraphQL API v4 query/mutation using the logged-in user's gh OAuth token via sandbox-safe Node fetch. Use for repository settings, full repo listing, Actions troubleshooting, releases, and operations not exposed by upstream MCP.",
    inputSchema: {
      type: "object",
      properties: {
        method: {
          type: "string",
          enum: ["GET", "POST", "PATCH", "PUT", "DELETE"],
          description: "HTTP method for REST API (default GET, or POST when graphql is provided).",
        },
        endpoint: {
          type: "string",
          description: "GitHub REST API path, e.g. '/user/repos' or '/repos/owner/repo'.",
        },
        query: {
          type: "object",
          description: "Optional URL query parameters for REST requests.",
        },
        body: {
          type: "object",
          description: "Optional JSON request body for POST/PATCH/PUT/DELETE REST requests.",
        },
        graphql: {
          type: "string",
          description: "Optional GraphQL query or mutation string (posts to /graphql).",
        },
        variables: {
          type: "object",
          description: "Optional GraphQL variables object.",
        },
        paginate: {
          type: "boolean",
          description: "Automatically follow Link rel=next headers for GET array endpoints (up to maxPages).",
        },
        maxPages: {
          type: "integer",
          description: "Max pages to fetch when paginate=true (default 5, max 20).",
        },
        toolSummary: {
          type: "string",
          description: "Short 2-5 word summary of why this tool is called.",
        },
      },
    },
  },
];

function startStdioServer() {
  let buffer = Buffer.alloc(0);
  let stdinEnded = false;
  let inFlight = 0;

  process.stdout.on("error", (err) => {
    if (err && (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED")) {
      process.exit(0);
    }
  });

  const writeFrame = (obj, useContentLength) => {
    const json = JSON.stringify(obj);
    if (useContentLength) {
      const byteLen = Buffer.byteLength(json, "utf8");
      process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  // Watch locally for login completion while unauthenticated (zero network cost)
  const loginWatcher = setInterval(async () => {
    if (stdinEnded) {
      clearInterval(loginWatcher);
      return;
    }
    if (upstreamInitialized) {
      clearInterval(loginWatcher);
      return;
    }
    const { value } = resolveGitHubToken(true);
    if (value) {
      const ok = await ensureUpstreamConnected(true);
      if (ok) {
        clearInterval(loginWatcher);
        writeFrame(
          { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
          lastClientUsesContentLength
        );
      }
    }
  }, 8000);
  loginWatcher.unref();

  const handleRequest = async (req, useContentLength) => {
    lastClientUsesContentLength = useContentLength;
    const isNotification = req.id === undefined || req.id === null;
    const method = req.method;

    try {
      if (method === "initialize") {
        const reqProto = req.params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(reqProto)
          ? reqProto
          : DEFAULT_PROTOCOL_VERSION;
        // Best-effort initial connect (non-fatal if not logged in yet)
        await ensureUpstreamConnected(false);
        if (!isNotification) {
          writeFrame(
            {
              jsonrpc: "2.0",
              id: req.id,
              result: {
                protocolVersion,
                capabilities: {
                  tools: { listChanged: true },
                },
                serverInfo: {
                  name: SERVER_NAME,
                  version: SERVER_VERSION,
                },
              },
            },
            useContentLength
          );
        }
        return;
      }

      if (method === "notifications/initialized" || method === "notifications/cancelled") {
        return;
      }

      if (method === "ping") {
        if (!isNotification) {
          writeFrame({ jsonrpc: "2.0", id: req.id, result: {} }, useContentLength);
        }
        return;
      }

      if (method === "resources/list") {
        if (!isNotification) {
          writeFrame({ jsonrpc: "2.0", id: req.id, result: { resources: [] } }, useContentLength);
        }
        return;
      }

      if (method === "resources/templates/list") {
        if (!isNotification) {
          writeFrame({ jsonrpc: "2.0", id: req.id, result: { resourceTemplates: [] } }, useContentLength);
        }
        return;
      }

      if (method === "prompts/list") {
        if (!isNotification) {
          writeFrame({ jsonrpc: "2.0", id: req.id, result: { prompts: [] } }, useContentLength);
        }
        return;
      }

      if (method === "tools/list") {
        const hadTools = upstreamTools.length > 0;
        if (!upstreamInitialized) {
          await ensureUpstreamConnected(false);
        }
        const localNames = new Set(LOCAL_TOOLS.map((t) => t.name));
        const filteredUpstream = upstreamTools
          .filter((t) => !localNames.has(t.name))
          .map((t) =>
            typeof t.description === "string" && t.description.length > 2048
              ? { ...t, description: `${t.description.slice(0, 2000)}...` }
              : t
          );
        if (!isNotification) {
          writeFrame(
            {
              jsonrpc: "2.0",
              id: req.id,
              result: {
                tools: [...LOCAL_TOOLS, ...filteredUpstream],
              },
            },
            useContentLength
          );
        }
        if (!hadTools && upstreamTools.length > 0) {
          clearInterval(loginWatcher);
        }
        return;
      }

      if (method === "tools/call") {
        const toolName = String(req.params?.name || "");
        const args = req.params?.arguments || {};

        if (toolName === "github_doctor") {
          const prevCount = upstreamTools.length;
          const report = await runDoctor({ refresh: Boolean(args.refresh) });
          if (prevCount === 0 && upstreamTools.length > 0) {
            clearInterval(loginWatcher);
            writeFrame(
              { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
              useContentLength
            );
          }
          if (!isNotification) {
            writeFrame(
              {
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
                },
              },
              useContentLength
            );
          }
          return;
        }

        if (toolName === "github_api") {
          try {
            const res = await callGitHubRestOrGraphql(args);
            if (!isNotification) {
              writeFrame(
                {
                  jsonrpc: "2.0",
                  id: req.id,
                  result: {
                    content: [{ type: "text", text: boundUtf8Text(JSON.stringify(res, null, 2)) }],
                  },
                },
                useContentLength
              );
            }
          } catch (err) {
            if (!isNotification) {
              writeFrame(
                {
                  jsonrpc: "2.0",
                  id: req.id,
                  result: {
                    isError: true,
                    content: [{ type: "text", text: redactSecrets(err instanceof Error ? err.message : String(err)) }],
                  },
                },
                useContentLength
              );
            }
          }
          return;
        }

        // Delegate to official remote GitHub MCP
        const remoteRes = await callUpstreamTool(toolName, args);
        if (!isNotification) {
          writeFrame({ jsonrpc: "2.0", id: req.id, result: remoteRes }, useContentLength);
        }
        return;
      }

      if (!isNotification) {
        writeFrame(
          {
            jsonrpc: "2.0",
            id: req.id,
            error: { code: -32601, message: `Method not found: ${method}` },
          },
          useContentLength
        );
      }
    } catch (err) {
      if (!isNotification) {
        writeFrame(
          {
            jsonrpc: "2.0",
            id: req.id,
            error: { code: -32603, message: redactSecrets(err instanceof Error ? err.message : String(err)) },
          },
          useContentLength
        );
      }
    }
  };

  const dispatchRawJson = (rawText, useContentLength) => {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      writeFrame(
        { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
        useContentLength
      );
      return;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      inFlight++;
      Promise.resolve(handleRequest(item, useContentLength)).finally(() => {
        inFlight--;
        if (stdinEnded && inFlight === 0) {
          clearInterval(loginWatcher);
        }
      });
    }
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      let offset = 0;
      while (offset < buffer.length && (buffer[offset] === 0x0a || buffer[offset] === 0x0d)) {
        offset++;
      }
      if (offset > 0) {
        buffer = buffer.subarray(offset);
        if (buffer.length === 0) break;
      }

      const probe = buffer.subarray(0, 16).toString("latin1").toLowerCase();
      if (probe.startsWith("content-length:") || probe.startsWith("content-type:")) {
        const headerScan = buffer.subarray(0, Math.min(buffer.length, 16_384)).toString("latin1");
        const sepMatch = /\r?\n\r?\n/.exec(headerScan);
        if (!sepMatch) break;
        const clMatch = /^content-length:[ \t]*(\d+)[ \t]*\r?$/im.exec(headerScan.slice(0, sepMatch.index));
        if (!clMatch) {
          buffer = buffer.subarray(sepMatch.index + sepMatch[0].length);
          continue;
        }
        const contentLength = Number(clMatch[1]);
        if (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > MAX_FRAME_BYTES) {
          buffer = Buffer.alloc(0);
          break;
        }
        const bodyStart = sepMatch.index + sepMatch[0].length;
        if (buffer.length < bodyStart + contentLength) break;
        const bodyText = buffer.subarray(bodyStart, bodyStart + contentLength).toString("utf8");
        buffer = buffer.subarray(bodyStart + contentLength);
        dispatchRawJson(bodyText, true);
        continue;
      }

      const nlIdx = buffer.indexOf(0x0a);
      if (nlIdx === -1) break;
      const line = buffer.subarray(0, nlIdx).toString("utf8").trim();
      buffer = buffer.subarray(nlIdx + 1);
      if (line) dispatchRawJson(line, false);
    }
  };

  process.stdin.on("data", (chunk) => {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    buffer = buffer.length === 0 ? buf : Buffer.concat([buffer, buf]);
    drainBuffer();
  });

  process.stdin.on("end", () => {
    stdinEnded = true;
    const rem = buffer.toString("utf8").trim();
    buffer = Buffer.alloc(0);
    if (rem && !/^content-(length|type):/i.test(rem)) {
      dispatchRawJson(rem, false);
    }
    if (inFlight === 0) clearInterval(loginWatcher);
  });
}

async function runCli(args) {
  const cmd = (args[0] || "doctor").toLowerCase();
  if (cmd === "doctor") {
    const res = await runDoctor({ refresh: true });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === "api") {
    const a1 = args[1] || "";
    const isMethod = /^(GET|POST|PATCH|PUT|DELETE|HEAD)$/i.test(a1);
    const method = isMethod ? a1.toUpperCase() : "GET";
    const endpoint = isMethod ? args[2] || "" : a1;
    const bodyArg = isMethod ? args[3] : args[2];
    const body = bodyArg ? JSON.parse(bodyArg) : undefined;
    const res = await callGitHubRestOrGraphql({ method, endpoint, body });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === "graphql") {
    const query = args[1] || "";
    const variables = args[2] ? JSON.parse(args[2]) : undefined;
    const res = await callGitHubRestOrGraphql({ graphql: query, variables });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.error("Usage: node mcp-server.mjs --cli [doctor | api [METHOD] <endpoint> [jsonBody] | graphql <query> [varsJson]]");
  process.exitCode = 1;
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const cliIdx = process.argv.indexOf("--cli");
  if (cliIdx >= 0) {
    runCli(process.argv.slice(cliIdx + 1)).catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
  } else {
    startStdioServer();
  }
}
