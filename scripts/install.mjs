#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const PLUGIN_DIR_NAME = "agy-github";
const MCP_SERVER_NAME = "agy-github_github";

const COPY_ITEMS = [
  "plugin.json",
  "mcp_config.json",
  "hooks.json",
  "assets",
  "scripts",
  "rules",
  "skills",
  "README.md",
  "README.zh-CN.md",
  "CONTRIBUTING.md",
  "CHANGELOG.md",
  "SECURITY.md",
  "LICENSE",
  "login.ps1",
  "login.sh",
  "package.json",
];

function getHomeDir() {
  if (process.platform === "win32") {
    const driveHome =
      process.env.HOMEDRIVE && process.env.HOMEPATH
        ? `${process.env.HOMEDRIVE}${process.env.HOMEPATH}`
        : "";
    return process.env.USERPROFILE || driveHome || process.env.HOME || os.homedir();
  }
  return process.env.HOME || process.env.USERPROFILE || os.homedir();
}

function getConfigBaseDir() {
  const geminiHome = process.env.GEMINI_HOME?.trim();
  return geminiHome
    ? path.join(path.resolve(geminiHome), "config")
    : path.join(getHomeDir(), ".gemini", "config");
}

function getInstallDir(projectDir, targetDir) {
  if (targetDir) return path.resolve(targetDir);
  if (projectDir) {
    return path.join(path.resolve(projectDir), ".agents", "plugins", PLUGIN_DIR_NAME);
  }
  return path.join(getConfigBaseDir(), "plugins", PLUGIN_DIR_NAME);
}

function getPolicyPath() {
  return path.join(getConfigBaseDir(), "agy-github-policy.json");
}

const SKIP_COPY_RE = /^(?:\.DS_Store|Thumbs\.db|\.env.*|.*\.local\..*|.*\.bak|.*\.log)$/i;

function copyRecursive(src, dst) {
  const base = path.basename(src);
  if (SKIP_COPY_RE.test(base)) return;
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const ent of fs.readdirSync(src)) {
      if (SKIP_COPY_RE.test(ent)) continue;
      copyRecursive(path.join(src, ent), path.join(dst, ent));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function parseFlagValue(args, flag) {
  const eqPrefix = `${flag}=`;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === flag && args[i + 1]) return args[i + 1];
    if (a.startsWith(eqPrefix)) return a.slice(eqPrefix.length);
  }
  return "";
}

function tryAgyCliSync(installDir) {
  try {
    const check = spawnSync("agy", ["--version"], {
      encoding: "utf8",
      timeout: 2500,
      windowsHide: true,
    });
    if (check.status !== 0) return null;
    const val = spawnSync("agy", ["plugin", "validate", "--strict", installDir], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    const en = spawnSync("agy", ["plugin", "enable", PLUGIN_DIR_NAME], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    return {
      agyFound: true,
      validateExit: val.status,
      enableExit: en.status,
    };
  } catch {
    return null;
  }
}

async function callLsRpc(method, body) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS?.trim() || "localhost:5387";
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim() || "";
  const url = `http://${addr}/exa.language_server_pb.LanguageServerService/${method}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      ...(csrf
        ? {
            "x-antigravity-csrf-token": csrf,
            "x-codeium-csrf-token": csrf,
          }
        : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} calling ${method}`);
  }
  return resp.json();
}

async function refreshAndCheckLs() {
  try {
    const pluginsRes = await callLsRpc("GetAllPlugins", {});
    const plugins = Array.isArray(pluginsRes?.plugins) ? pluginsRes.plugins : [];
    const found = plugins.find(
      (p) =>
        p?.name === PLUGIN_DIR_NAME ||
        String(p?.path || "").replace(/\\/g, "/").endsWith(`/${PLUGIN_DIR_NAME}`)
    );
    await callLsRpc("RefreshMcpServers", { serverName: MCP_SERVER_NAME }).catch(() => null);
    await new Promise((r) => setTimeout(r, 900));
    const statesRes = await callLsRpc("GetMcpServerStates", {});
    const states = Array.isArray(statesRes?.states) ? statesRes.states : [];
    const mcpState = states.find((s) => s?.spec?.serverName === MCP_SERVER_NAME);
    return {
      reachable: true,
      pluginFound: Boolean(found),
      pluginDisabled: Boolean(found?.disabled),
      hooksActive: Boolean((found?.hooksJson || "").length > 0),
      skills: (found?.skills || []).map((s) => s?.name),
      mcpStatus: mcpState?.status || null,
      toolCount: Array.isArray(mcpState?.tools) ? mcpState.tools.length : 0,
    };
  } catch (err) {
    return {
      reachable: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function handlePolicyCommand(args) {
  const cfgPath = getPolicyPath();
  if (args.includes("--reset")) {
    if (fs.existsSync(cfgPath)) {
      fs.rmSync(cfgPath, { force: true });
    }
    console.log(JSON.stringify({ ok: true, reset: true, configPath: cfgPath }, null, 2));
    return;
  }

  let current = {};
  if (fs.existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        current = parsed;
      }
    } catch {
      current = {};
    }
  }

  let mutated = false;
  const confirmMain = parseFlagValue(args, "--confirm-main");
  if (confirmMain) {
    const low = confirmMain.toLowerCase();
    if (!["on", "off", "true", "false"].includes(low)) {
      console.error(`Invalid --confirm-main '${confirmMain}'. Use: on | off`);
      process.exit(1);
    }
    current.confirmProtectedBranchWrite = ["on", "true"].includes(low);
    mutated = true;
  }

  const confirmMerge = parseFlagValue(args, "--confirm-merge");
  if (confirmMerge) {
    const low = confirmMerge.toLowerCase();
    if (!["on", "off", "true", "false"].includes(low)) {
      console.error(`Invalid --confirm-merge '${confirmMerge}'. Use: on | off`);
      process.exit(1);
    }
    current.confirmPullRequestMerge = ["on", "true"].includes(low);
    mutated = true;
  }

  const branchesRaw = parseFlagValue(args, "--protected-branches");
  if (branchesRaw) {
    const branches = branchesRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (branches.length === 0) {
      console.error("--protected-branches must contain at least one branch name");
      process.exit(1);
    }
    current.protectedBranches = branches;
    mutated = true;
  }

  const maxBytesRaw = parseFlagValue(args, "--max-bytes");
  if (maxBytesRaw) {
    const n = Number(maxBytesRaw);
    if (!Number.isFinite(n) || n < 4096 || n > 524288) {
      console.error("--max-bytes must be between 4096 and 524288");
      process.exit(1);
    }
    current.maxOutputBytes = Math.trunc(n);
    mutated = true;
  }

  if (mutated) {
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
  }

  const effective = {
    protectedBranches: current.protectedBranches ?? ["main", "master", "prod", "production", "release"],
    confirmProtectedBranchWrite: current.confirmProtectedBranchWrite ?? true,
    confirmPullRequestMerge: current.confirmPullRequestMerge ?? true,
    confirmRepoVisibilityChange: current.confirmRepoVisibilityChange ?? true,
    confirmRepoDeleteOrTransfer: current.confirmRepoDeleteOrTransfer ?? true,
    confirmForcePushAndRefDelete: current.confirmForcePushAndRefDelete ?? true,
    confirmSecretsAndSecurity: current.confirmSecretsAndSecurity ?? true,
    confirmPublicRelease: current.confirmPublicRelease ?? true,
    blockTokenExfiltration: current.blockTokenExfiltration ?? true,
    maxOutputBytes: current.maxOutputBytes ?? 65536,
  };

  console.log(
    JSON.stringify(
      {
        configPath: cfgPath,
        exists: fs.existsSync(cfgPath),
        saved: current,
        effective,
      },
      null,
      2
    )
  );
}

function printHelp() {
  console.log(
    [
      "agy-github CLI",
      "",
      "Usage:",
      "  agy-github <command> [options]",
      "",
      "Commands:",
      "  install [--project <dir>] [--target <dir>] [--no-ls]",
      "      Install plugin files into ~/.gemini/config/plugins/agy-github (or project).",
      "  update [--project <dir>] [--target <dir>] [--no-ls]",
      "      Update plugin files while preserving rules/AGENTS.local.md.",
      "  uninstall [--project <dir>] [--target <dir>]",
      "      Remove installed plugin directory.",
      "  doctor [--project <dir>] [--target <dir>] [--no-ls]",
      "      Check installed files, gh OAuth, remote MCP, git credentials, and LS state.",
      "  policy [--show|--reset|--confirm-main <on|off>|--confirm-merge <on|off>|--protected-branches <csv>|--max-bytes <n>]",
      "      Inspect or update ~/.gemini/config/agy-github-policy.json.",
      "  mcp [...args]",
      "      Start the stdio MCP bridge directly (for standalone MCP hosts).",
      "  mcp-config",
      "      Print standard mcpServers JSON snippets.",
    ].join("\n")
  );
}

async function main() {
  const args = process.argv.slice(2);
  const first = args[0] || "install";
  const cmd = first.startsWith("-") && !["-h", "--help"].includes(first) ? "install" : first.toLowerCase();
  const flagArgs = cmd === first.toLowerCase() ? args.slice(1) : args;

  if (cmd === "-h" || cmd === "--help" || cmd === "help") {
    printHelp();
    return;
  }

  const projectDir = parseFlagValue(flagArgs, "--project");
  const targetDir = parseFlagValue(flagArgs, "--target");
  const installDir = getInstallDir(projectDir, targetDir);

  if (cmd === "mcp") {
    const serverScript = path.join(REPO_ROOT, "scripts", "mcp-server.mjs");
    const child = spawn(process.execPath, [serverScript, ...flagArgs], {
      stdio: "inherit",
    });
    child.on("exit", (code) => {
      process.exit(code ?? 0);
    });
    return;
  }

  if (cmd === "mcp-config") {
    const serverScript = path.join(REPO_ROOT, "scripts", "mcp-server.mjs").replace(/\\/g, "/");
    console.log(
      JSON.stringify(
        {
          npx: {
            mcpServers: {
              "agy-github": {
                command: "npx",
                args: ["-y", "agy-github", "mcp"],
              },
            },
          },
          localNode: {
            mcpServers: {
              "agy-github": {
                command: "node",
                args: [serverScript],
              },
            },
          },
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "policy") {
    handlePolicyCommand(flagArgs);
    return;
  }

  if (cmd === "install" || cmd === "update") {
    const requiredFiles = [
      path.join(REPO_ROOT, "plugin.json"),
      path.join(REPO_ROOT, "scripts", "mcp-server.mjs"),
      path.join(REPO_ROOT, "scripts", "pre-tool-guard.mjs"),
    ];
    for (const f of requiredFiles) {
      if (!fs.existsSync(f)) {
        console.error(`Missing plugin file: ${f}`);
        process.exit(1);
      }
    }

    const localRulePath = path.join(installDir, "rules", "AGENTS.local.md");
    const preservedLocalRule = fs.existsSync(localRulePath)
      ? fs.readFileSync(localRulePath, "utf8")
      : null;

    fs.mkdirSync(installDir, { recursive: true });
    let copied = 0;
    for (const item of COPY_ITEMS) {
      const src = path.join(REPO_ROOT, item);
      if (fs.existsSync(src)) {
        copyRecursive(src, path.join(installDir, item));
        copied++;
      }
    }

    if (preservedLocalRule !== null) {
      fs.mkdirSync(path.dirname(localRulePath), { recursive: true });
      fs.writeFileSync(localRulePath, preservedLocalRule, "utf8");
    }

    const isGlobal = !projectDir && !targetDir;
    const agyCli = isGlobal ? tryAgyCliSync(installDir) : null;
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: cmd,
          installDir,
          copiedItems: copied,
          preservedLocalRule: preservedLocalRule !== null,
          ...(agyCli ? { agyCli } : {}),
        },
        null,
        2
      )
    );

    if (isGlobal && !flagArgs.includes("--no-ls")) {
      const ls = await refreshAndCheckLs();
      console.log("Language Server status:", JSON.stringify(ls, null, 2));
    }
    return;
  }

  if (cmd === "uninstall") {
    if (fs.existsSync(installDir)) {
      fs.rmSync(installDir, { recursive: true, force: true });
      console.log(`Removed ${installDir}`);
    } else {
      console.log(`Not installed at ${installDir}`);
    }
    return;
  }

  if (cmd === "doctor") {
    const installedManifest = fs.existsSync(path.join(installDir, "plugin.json"));
    const installedHooks = fs.existsSync(path.join(installDir, "hooks.json"));
    const installedServer = path.join(installDir, "scripts", "mcp-server.mjs");
    const installedGuard = path.join(installDir, "scripts", "pre-tool-guard.mjs");
    const repoServer = path.join(REPO_ROOT, "scripts", "mcp-server.mjs");
    const targetServer = fs.existsSync(installedServer) ? installedServer : repoServer;

    let bridgeDoctor = null;
    if (fs.existsSync(targetServer)) {
      try {
        const out = execFileSync(process.execPath, [targetServer, "--cli", "doctor"], {
          encoding: "utf8",
          timeout: 15000,
          windowsHide: true,
        });
        bridgeDoctor = JSON.parse(out);
      } catch (err) {
        bridgeDoctor = { error: err instanceof Error ? err.message : String(err) };
      }
    }

    const ls = !projectDir && !targetDir && !flagArgs.includes("--no-ls") ? await refreshAndCheckLs() : null;
    console.log(
      JSON.stringify(
        {
          nodeVersion: process.version,
          installDir,
          installed: installedManifest,
          hooksInstalled: installedHooks,
          hasScripts: fs.existsSync(installedServer) && fs.existsSync(installedGuard),
          bridgeDoctor,
          ...(ls ? { ls } : {}),
        },
        null,
        2
      )
    );
    return;
  }

  console.error(`Unknown subcommand: ${cmd}. Run with --help to see supported commands.`);
  process.exit(1);
}

void main();
