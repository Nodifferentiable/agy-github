import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { assertAllowedUpstreamUrl, redactSecrets } from "../scripts/mcp-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SERVER_PATH = path.join(ROOT, "scripts", "mcp-server.mjs");
const GUARD_PATH = path.join(ROOT, "scripts", "pre-tool-guard.mjs");
const INSTALL_PATH = path.join(ROOT, "scripts", "install.mjs");

class McpBridgeHarness {
  constructor(envOverrides = {}, useContentLength = false) {
    this.useContentLength = useContentLength;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);

    const isolatedTmp = os.tmpdir();
    const env = {
      ...process.env,
      GH_PATH: path.join(isolatedTmp, "nonexistent-gh-bin"),
      GIT_PATH: path.join(isolatedTmp, "nonexistent-git-bin"),
      AGY_GITHUB_TOKEN: "",
      GH_TOKEN: "",
      GITHUB_PERSONAL_ACCESS_TOKEN: "",
      GITHUB_TOKEN: "",
      GEMINI_HOME: path.join(isolatedTmp, "agy-gh-no-home"),
      PLUGIN_DATA: path.join(isolatedTmp, "agy-gh-no-data"),
      HOME: path.join(isolatedTmp, "agy-gh-no-user"),
      USERPROFILE: path.join(isolatedTmp, "agy-gh-no-user"),
      ...envOverrides,
    };

    this.child = spawn(process.execPath, [SERVER_PATH], {
      stdio: ["pipe", "pipe", "pipe"],
      env,
      windowsHide: true,
    });

    this.child.stdout.on("data", (chunk) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      this.buffer = this.buffer.length === 0 ? buf : Buffer.concat([this.buffer, buf]);
      this.drain();
    });
  }

  drain() {
    while (this.buffer.length > 0) {
      let off = 0;
      while (off < this.buffer.length && (this.buffer[off] === 10 || this.buffer[off] === 13)) {
        off++;
      }
      if (off > 0) {
        this.buffer = this.buffer.subarray(off);
        if (this.buffer.length === 0) break;
      }

      const probe = this.buffer.subarray(0, 16).toString("latin1").toLowerCase();
      if (probe.startsWith("content-length:")) {
        const scan = this.buffer.subarray(0, Math.min(this.buffer.length, 4096)).toString("latin1");
        const sep = /\r?\n\r?\n/.exec(scan);
        if (!sep) break;
        const cl = Number(/content-length:\s*(\d+)/i.exec(scan.slice(0, sep.index))[1]);
        const start = sep.index + sep[0].length;
        if (this.buffer.length < start + cl) break;
        const body = this.buffer.subarray(start, start + cl).toString("utf8");
        this.buffer = this.buffer.subarray(start + cl);
        this.handleMessage(JSON.parse(body));
        continue;
      }

      const nl = this.buffer.indexOf(10);
      if (nl === -1) break;
      const line = this.buffer.subarray(0, nl).toString("utf8").trim();
      this.buffer = this.buffer.subarray(nl + 1);
      if (line) this.handleMessage(JSON.parse(line));
    }
  }

  handleMessage(msg) {
    if (msg.id !== undefined && msg.id !== null) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        p.resolve(msg);
      }
    }
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const frame = this.useContentLength
      ? `Content-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n${payload}`
      : `${payload}\n`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${method}`));
      }, 6000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
      });
      this.child.stdin.write(frame, "utf8");
    });
  }

  async close() {
    this.child.stdin.end();
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try {
          this.child.kill();
        } catch {}
        resolve();
      }, 1000);
      this.child.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

function startMockGitHubServer() {
  const recordedCalls = [];
  let port = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);

      if (url.pathname === "/user") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "x-oauth-scopes": "repo, read:org",
          "x-ratelimit-remaining": "4999",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": "1800000000",
        });
        res.end(
          JSON.stringify({
            login: "octocat",
            name: "The Octocat",
            id: 42,
            plan: { name: "pro" },
            public_repos: 8,
            total_private_repos: 2,
          })
        );
        return;
      }

      if (url.pathname === "/user/repos") {
        const page = url.searchParams.get("page") || "1";
        res.setHeader("Content-Type", "application/json");
        res.setHeader("x-ratelimit-remaining", "4998");
        if (page === "1") {
          res.setHeader("Link", `<http://127.0.0.1:${port}/user/repos?page=2>; rel="next"`);
          res.writeHead(200);
          res.end(JSON.stringify([{ name: "repo-one", private: false }]));
        } else {
          res.writeHead(200);
          res.end(JSON.stringify([{ name: "repo-two", private: true }]));
        }
        return;
      }

      if (url.pathname === "/huge") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "x-ratelimit-remaining": "4997",
        });
        res.end(JSON.stringify({ blob: "中文测试🚀 ".repeat(500) }));
        return;
      }

      if (url.pathname === "/graphql") {
        const parsed = JSON.parse(rawBody || "{}");
        recordedCalls.push({ kind: "graphql", parsed });
        res.writeHead(200, {
          "Content-Type": "application/json",
          "x-ratelimit-remaining": "4996",
        });
        res.end(JSON.stringify({ data: { viewer: { login: "octocat" } } }));
        return;
      }

      if (url.pathname === "/mcp") {
        const rpc = JSON.parse(rawBody || "{}");
        recordedCalls.push({ kind: "mcp", method: rpc.method, params: rpc.params, headers: req.headers });

        if (rpc.method === "initialize") {
          const payload = JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: { listChanged: true } },
              serverInfo: { name: "mock-github-remote", version: "1.0.0" },
            },
          });
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Mcp-Session-Id": "sess-mock-1",
          });
          res.end(`event: message\ndata: ${payload}\n\n`);
          return;
        }

        if (rpc.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return;
        }

        if (rpc.method === "tools/list") {
          const payload = JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              tools: [
                {
                  name: "get_me",
                  description: "Get authenticated user",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            },
          });
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.end(`event: message\ndata: ${payload}\n\n`);
          return;
        }

        if (rpc.method === "tools/call") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      echoedName: rpc.params?.name,
                      echoedArgs: rpc.params?.arguments,
                    }),
                  },
                ],
              },
            })
          );
          return;
        }
      }

      res.writeHead(404);
      res.end("Not found");
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      port = addr.port;
      resolve({
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        recordedCalls,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

test("1. Importing policy.mjs does not emit stdout and unauthenticated bridge degrades cleanly", async () => {
  const importOut = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", `import ${JSON.stringify(new URL("../scripts/policy.mjs", import.meta.url).href)};`],
    { encoding: "utf8", windowsHide: true }
  );
  assert.equal(importOut, "");

  const client = new McpBridgeHarness();
  try {
    const init = await client.request("initialize", { protocolVersion: "2025-03-26" });
    assert.equal(init.result.protocolVersion, "2025-03-26");
    assert.equal(init.result.serverInfo.name, "agy-github");

    const list = await client.request("tools/list");
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ["github_doctor", "github_api"]
    );

    const doc = await client.request("tools/call", {
      name: "github_doctor",
      arguments: {},
    });
    assert.ok(!doc.result.isError);
    const parsed = JSON.parse(doc.result.content[0].text);
    assert.equal(parsed.auth.authenticated, false);
    assert.equal(parsed.remoteMcp.connected, false);
    assert.ok(parsed.guardrails.hooksPresent);
    assert.equal(parsed.guardrails.effectivePolicy.confirmPullRequestMerge, true);
  } finally {
    await client.close();
  }
});

test("2. Authenticated bridge proxies SSE remote MCP, strips toolSummary, paginates REST, runs GraphQL, and bounds UTF-8", async () => {
  const mock = await startMockGitHubServer();
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-gh-bridge-"));
  fs.writeFileSync(
    path.join(tmpHome, ".gitconfig"),
    "[credential \"https://github.com\"]\n\thelper = !gh auth git-credential\n",
    "utf8"
  );

  const client = new McpBridgeHarness(
    {
      AGY_GITHUB_TOKEN: "mock_test_token_0000",
      AGY_GITHUB_ALLOW_LOOPBACK_TEST: "1",
      AGY_GITHUB_API_URL: mock.baseUrl,
      AGY_GITHUB_MCP_URL: `${mock.baseUrl}/mcp`,
      AGY_GITHUB_MAX_BYTES: "4096",
      HOME: tmpHome,
      USERPROFILE: tmpHome,
    },
    true
  );

  try {
    const init = await client.request("initialize", { protocolVersion: "2025-03-26" });
    assert.equal(init.result.serverInfo.name, "agy-github");

    const list = await client.request("tools/list");
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ["github_doctor", "github_api", "get_me"]
    );

    const doc = await client.request("tools/call", {
      name: "github_doctor",
      arguments: { refresh: false },
    });
    const docJson = JSON.parse(doc.result.content[0].text);
    assert.equal(docJson.auth.authenticated, true);
    assert.equal(docJson.auth.user.login, "octocat");
    assert.deepEqual(docJson.auth.scopes, ["repo", "read:org"]);
    assert.equal(docJson.remoteMcp.connected, true);
    assert.equal(docJson.remoteMcp.toolCount, 1);
    assert.ok(docJson.git.credentialHelpers.some((line) => line.includes("gh auth git-credential")));

    const remoteCall = await client.request("tools/call", {
      name: "get_me",
      arguments: { toolSummary: "Fetch user profile" },
    });
    const echoed = JSON.parse(remoteCall.result.content[0].text);
    assert.equal(echoed.echoedName, "get_me");
    assert.equal(echoed.echoedArgs.toolSummary, undefined);

    const mcpCallReq = mock.recordedCalls.find(
      (c) => c.kind === "mcp" && c.method === "tools/call"
    );
    assert.equal(mcpCallReq.headers["mcp-session-id"], "sess-mock-1");

    const paged = await client.request("tools/call", {
      name: "github_api",
      arguments: { method: "GET", endpoint: "/user/repos", paginate: true, maxPages: 5 },
    });
    const pagedJson = JSON.parse(paged.result.content[0].text);
    assert.equal(pagedJson.count, 2);
    assert.deepEqual(
      pagedJson.data.map((r) => r.name),
      ["repo-one", "repo-two"]
    );

    const gql = await client.request("tools/call", {
      name: "github_api",
      arguments: { graphql: "query { viewer { login } }" },
    });
    const gqlJson = JSON.parse(gql.result.content[0].text);
    assert.equal(gqlJson.data.data.viewer.login, "octocat");

    const huge = await client.request("tools/call", {
      name: "github_api",
      arguments: { method: "GET", endpoint: "/huge" },
    });
    const hugeText = huge.result.content[0].text;
    assert.ok(Buffer.byteLength(hugeText, "utf8") <= 4096);
    assert.ok(!hugeText.includes("\uFFFD"));
    assert.match(hugeText, /\[truncated to 4096 UTF-8 bytes/);
  } finally {
    await client.close();
    await mock.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("3. install.mjs CLI handles project install, update preserving AGENTS.local.md, policy config, mcp-config, and uninstall", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-gh-cli-"));
  const projectDir = path.join(tmpDir, "project");
  const geminiHome = path.join(tmpDir, "gemini-home");
  fs.mkdirSync(projectDir, { recursive: true });
  const env = { ...process.env, GEMINI_HOME: geminiHome };
  const installedDir = path.join(projectDir, ".agents", "plugins", "agy-github");

  try {
    const installed = JSON.parse(
      execFileSync(process.execPath, [INSTALL_PATH, "install", "--project", projectDir], {
        encoding: "utf8",
        env,
        windowsHide: true,
      })
    );
    assert.equal(installed.ok, true);
    assert.equal(installed.action, "install");
    assert.equal(installed.installDir, installedDir);
    assert.equal(fs.existsSync(path.join(installedDir, "plugin.json")), true);
    assert.equal(fs.existsSync(path.join(installedDir, "hooks.json")), true);
    assert.equal(fs.existsSync(path.join(installedDir, "scripts", "mcp-server.mjs")), true);
    assert.equal(fs.existsSync(path.join(installedDir, "scripts", "pre-tool-guard.mjs")), true);

    const localRulePath = path.join(installedDir, "rules", "AGENTS.local.md");
    const customRule = "# custom repo rule\nkeep_me: true\n";
    fs.writeFileSync(localRulePath, customRule, "utf8");

    const updated = JSON.parse(
      execFileSync(process.execPath, [INSTALL_PATH, "update", "--project", projectDir], {
        encoding: "utf8",
        env,
        windowsHide: true,
      })
    );
    assert.equal(updated.ok, true);
    assert.equal(updated.action, "update");
    assert.equal(updated.preservedLocalRule, true);
    assert.equal(fs.readFileSync(localRulePath, "utf8"), customRule);

    const policySet = JSON.parse(
      execFileSync(
        process.execPath,
        [
          INSTALL_PATH,
          "policy",
          "--confirm-main",
          "off",
          "--confirm-merge",
          "off",
          "--protected-branches",
          "main,release",
          "--max-bytes",
          "16384",
        ],
        { encoding: "utf8", env, windowsHide: true }
      )
    );
    assert.equal(policySet.configPath, path.join(geminiHome, "config", "agy-github-policy.json"));
    assert.equal(policySet.effective.confirmProtectedBranchWrite, false);
    assert.equal(policySet.effective.confirmPullRequestMerge, false);
    assert.deepEqual(policySet.effective.protectedBranches, ["main", "release"]);
    assert.equal(policySet.effective.maxOutputBytes, 16384);

    const policyReset = JSON.parse(
      execFileSync(process.execPath, [INSTALL_PATH, "policy", "--reset"], {
        encoding: "utf8",
        env,
        windowsHide: true,
      })
    );
    assert.equal(policyReset.ok, true);
    assert.equal(fs.existsSync(policySet.configPath), false);

    const mcpCfg = JSON.parse(
      execFileSync(process.execPath, [INSTALL_PATH, "mcp-config"], {
        encoding: "utf8",
        env,
        windowsHide: true,
      })
    );
    assert.equal(mcpCfg.npx.mcpServers["agy-github"].command, "npx");
    assert.equal(mcpCfg.localNode.mcpServers["agy-github"].command, "node");

    execFileSync(process.execPath, [INSTALL_PATH, "uninstall", "--project", projectDir], {
      encoding: "utf8",
      env,
      windowsHide: true,
    });
    assert.equal(fs.existsSync(installedDir), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("4. Cross-platform installer and login wrappers pass LF and syntax validation", () => {
  for (const shName of ["install.sh", "login.sh"]) {
    const shPath = path.join(ROOT, shName);
    const raw = fs.readFileSync(shPath, "utf8");
    assert.equal(raw.includes("\r"), false, `${shName} must use LF line endings without CR`);
    const shCheck = spawnSync("sh", ["-n", shPath], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    if (!shCheck.error) {
      assert.equal(shCheck.status, 0, shCheck.stderr || `sh -n ${shName} failed`);
    } else if (process.platform !== "win32" || shCheck.error.code !== "ENOENT") {
      throw shCheck.error;
    }
  }

  for (const ps1Name of ["install.ps1", "login.ps1"]) {
    const ps1Path = path.join(ROOT, ps1Name);
    assert.ok(fs.existsSync(ps1Path));
    if (process.platform === "win32") {
      execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "$errors = $null; $tokens = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:PS1_PATH, [ref]$tokens, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { $_.Message }; exit 1 }",
        ],
        {
          encoding: "utf8",
          env: { ...process.env, PS1_PATH: ps1Path },
          timeout: 8000,
          windowsHide: true,
        }
      );
    }
  }
});

test("5. SSRF URL allowlist blocks non-GitHub hosts by default and redactSecrets scrubs tokens", async () => {
  const prevAllow = process.env.AGY_GITHUB_ALLOW_LOOPBACK_TEST;
  delete process.env.AGY_GITHUB_ALLOW_LOOPBACK_TEST;
  try {
    assert.throws(() => assertAllowedUpstreamUrl("http://127.0.0.1:9999/repos", "api"), /non-HTTPS/i);
    assert.throws(() => assertAllowedUpstreamUrl("https://evil.example/repos", "api"), /non-GitHub API host/i);
    assert.throws(() => assertAllowedUpstreamUrl("https://evil.example/mcp", "mcp"), /untrusted remote MCP host/i);
    assert.equal(assertAllowedUpstreamUrl("https://api.github.com/user", "api").hostname, "api.github.com");
    assert.equal(assertAllowedUpstreamUrl("https://api.githubcopilot.com/mcp/", "mcp").hostname, "api.githubcopilot.com");
  } finally {
    if (prevAllow !== undefined) process.env.AGY_GITHUB_ALLOW_LOOPBACK_TEST = prevAllow;
  }

  const fakeGhToken = ["ghp", "1234567890abcdef"].join("_");
  const fakePat = ["github", "pat", "abcdef1234567890"].join("_");
  const scrubbed = redactSecrets(`Failed with ${fakeGhToken}, ${fakePat}, Authorization: Bearer secret_abc`);
  assert.ok(!scrubbed.includes(fakeGhToken));
  assert.ok(!scrubbed.includes(fakePat));
  assert.ok(!scrubbed.includes("secret_abc"));

  const client = new McpBridgeHarness({
    AGY_GITHUB_TOKEN: "mock_test_token_0000",
    AGY_GITHUB_API_URL: "http://127.0.0.1:9999",
  });
  try {
    await client.request("initialize", { protocolVersion: "2025-03-26" });
    const res = await client.request("tools/call", {
      name: "github_api",
      arguments: { method: "GET", endpoint: "/user/repos" },
    });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /Refused non-HTTPS api URL/i);
  } finally {
    await client.close();
  }
});
