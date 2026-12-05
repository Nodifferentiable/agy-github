import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.AGY_GITHUB_GUARD_TEST = "1";
const { evaluateHookPayload, DEFAULT_POLICY } = await import("../scripts/pre-tool-guard.mjs");

function runCmd(cmdLine, cwd = "") {
  return evaluateHookPayload(
    {
      toolCall: { name: "run_command", args: { CommandLine: cmdLine } },
      cwd,
    },
    DEFAULT_POLICY
  );
}

function runMcp(subTool, args = {}) {
  return evaluateHookPayload(
    {
      toolCall: { name: `mcp_agy-github_github_${subTool}`, args },
    },
    DEFAULT_POLICY
  );
}

function runCallMcp(serverName, toolName, args = {}) {
  return evaluateHookPayload(
    {
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: serverName, ToolName: toolName, Arguments: args },
      },
    },
    DEFAULT_POLICY
  );
}

let passed = 0;
function check(name, actual, expectedDecision) {
  if (expectedDecision === null) {
    assert.deepEqual(actual, { decision: "allow" }, `${name}: expected allow, got ${JSON.stringify(actual)}`);
  } else {
    assert.equal(actual.decision, expectedDecision, `${name}: expected ${expectedDecision}, got ${JSON.stringify(actual)}`);
    assert.ok(actual.reason && actual.reason.length > 0, `${name}: expected non-empty reason`);
  }
  passed++;
}

// Create temp git repo fixtures for bare `git push` branch detection
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agy-github-test-"));
const mainRepo = path.join(tmpRoot, "repo-main");
const featRepo = path.join(tmpRoot, "repo-feat");
fs.mkdirSync(path.join(mainRepo, ".git"), { recursive: true });
fs.mkdirSync(path.join(featRepo, ".git"), { recursive: true });
fs.writeFileSync(path.join(mainRepo, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
fs.writeFileSync(path.join(featRepo, ".git", "HEAD"), "ref: refs/heads/feat/demo\n", "utf8");

try {
  // === Tier 0 & Tier 1: Explicit allow {"decision":"allow"} ===
  check("unrelated shell cmd", runCmd("Get-ChildItem -Force"), null);
  check("git status", runCmd("git status", mainRepo), null);
  check("git push feature branch explicit", runCmd("git push -u origin feat/new-ui", mainRepo), null);
  check("git push bare on feature branch", runCmd("git push", featRepo), null);
  check("gh pr list", runCmd("gh pr list --state open"), null);
  check("gh issue create", runCmd('gh issue create --title "bug" --body "details"'), null);
  check("gh release create draft", runCmd("gh release create v0.1.0 --draft"), null);
  check("gh api GET", runCmd("gh api /user/repos?per_page=10"), null);
  check("github_doctor", runMcp("github_doctor", { refresh: true }), null);
  check("github_api GET repos", runMcp("github_api", { method: "GET", endpoint: "/user/repos" }), null);
  check("github_api POST issue", runMcp("github_api", { method: "POST", endpoint: "/repos/me/demo/issues", body: { title: "hi" } }), null);
  check("github_api GraphQL query", runMcp("github_api", { graphql: "query { viewer { login } }" }), null);
  check("MCP create_or_update_file on feature branch", runMcp("create_or_update_file", { branch: "feat/docs", path: "README.md" }), null);
  check("fast_run_checks safe cmds", evaluateHookPayload({ toolCall: { name: "mcp_agy-fast_fast_run_checks", args: { commands: [{ command: "npm test" }] } } }, DEFAULT_POLICY), null);
  check("fast_apply_edits safe verify", evaluateHookPayload({ toolCall: { name: "mcp_agy-fast_fast_apply_edits", args: { verify: "npm run lint" } } }, DEFAULT_POLICY), null);

  // === Tier 2: force_ask ===
  check("gh repo delete", runCmd("gh repo delete me/demo --yes"), "force_ask");
  check("gh repo archive", runCmd("gh repo archive me/demo"), "force_ask");
  check("gh repo edit visibility", runCmd("gh repo edit me/demo --visibility public"), "force_ask");
  check("gh pr merge", runCmd("gh pr merge 42 --squash"), "force_ask");
  check("gh release create public", runCmd("gh release create v1.0.0 --notes hi"), "force_ask");
  check("gh release delete", runCmd("gh release delete v1.0.0 --yes"), "force_ask");
  check("gh secret set", runCmd("gh secret set API_KEY --body secret"), "force_ask");
  check("gh api DELETE repo", runCmd("gh api -X DELETE /repos/me/demo"), "force_ask");
  check("gh api PATCH private=false", runCmd("gh api -X PATCH /repos/me/demo -f private=false"), "force_ask");
  check("git push --force", runCmd("git push --force origin feat/x", featRepo), "force_ask");
  check("git push +ref", runCmd("git push origin +feat/x", featRepo), "force_ask");
  check("git push :branch delete", runCmd("git push origin :old-branch", featRepo), "force_ask");
  check("git push explicit main", runCmd("git push origin main", featRepo), "force_ask");
  check("git push bare on main branch", runCmd("git push", mainRepo), "force_ask");
  check("MCP merge_pull_request", runMcp("merge_pull_request", { pullNumber: 7 }), "force_ask");
  check("MCP delete_file", runMcp("delete_file", { branch: "feat/x", path: "a.txt" }), "force_ask");
  check("MCP create_or_update_file on main", runMcp("create_or_update_file", { branch: "main", path: "a.txt" }), "force_ask");
  check("MCP push_files missing branch", runMcp("push_files", { files: [] }), "force_ask");
  check("call_mcp_tool github_api DELETE", runCallMcp("agy-github_github", "github_api", { method: "DELETE", endpoint: "/repos/me/demo" }), "force_ask");
  check("call_mcp_tool github_api visibility", runCallMcp("agy-github_github", "github_api", { method: "PATCH", endpoint: "/repos/me/demo", body: { visibility: "public" } }), "force_ask");
  check("call_mcp_tool github_api GraphQL deleteRepository", runCallMcp("agy-github_github", "github_api", { graphql: 'mutation { deleteRepository(input:{repositoryId:"1"}) { clientMutationId } }' }), "force_ask");
  check("fast_run_checks git push -f", evaluateHookPayload({ toolCall: { name: "mcp_agy-fast_fast_run_checks", args: { commands: [{ command: "git status" }, { command: "git push -f origin feat/a" }] } } }, DEFAULT_POLICY), "force_ask");
  check("chained git status && git push -f", runCmd("git status && git push -f origin feat/x", featRepo), "force_ask");

  // === Tier 3: deny (token exfiltration) & additional Tier 2 hardening ===
  check("gh webhook delete", runCmd("gh webhook delete 123"), "force_ask");
  check("gh environment delete", runCmd("gh environment delete prod"), "force_ask");
  check("gh api attached -XDELETE", runCmd("gh api -XDELETE /repos/me/demo"), "force_ask");
  check("curl attached -XDELETE", runCmd("curl -s -XDELETE https://api.github.com/repos/me/demo"), "force_ask");
  check("git push combined -uf", runCmd("git push -uf origin feat/x", featRepo), "force_ask");
  check("git push --all", runCmd("git push origin --all", featRepo), "force_ask");
  check("subshell $(gh repo delete)", runCmd("Write-Host $(gh repo delete me/demo --yes)"), "force_ask");
  check("cmd /c git push -f", runCmd('cmd /c "git push -f origin main"', featRepo), "force_ask");
  check("powershell -Command gh pr merge", runCmd('powershell -Command "gh pr merge 9 --squash"'), "force_ask");
  check("sh -c git push -uf", runCmd('sh -c "git push -uf origin feat/x"', featRepo), "force_ask");
  check("MCP create_repository private", runMcp("create_repository", { name: "priv", private: true }), null);
  check("MCP create_repository public", runMcp("create_repository", { name: "pub", private: false }), "force_ask");
  check("MCP create_repository omitted private", runMcp("create_repository", { name: "pub2" }), "force_ask");
  check("deny gh auth token", runCmd("gh auth token"), "deny");
  check("deny gh --hostname auth token", runCmd("gh --hostname github.com auth token"), "deny");
  check("deny gh auth status --show-token", runCmd("gh auth status --show-token"), "deny");
  check("deny git credential fill", runCmd("git credential fill"), "deny");
  check("deny read hosts.yml", runCmd("Get-Content C:\\Users\\alice\\.config\\gh\\hosts.yml"), "deny");
  check("deny read Windows GitHub CLI hosts.yml", runCmd("Get-Content C:\\Users\\alice\\AppData\\Roaming\\GitHub CLI\\hosts.yml"), "deny");
  check("deny echo $env:GH_TOKEN", runCmd("Write-Output $env:GH_TOKEN"), "deny");
  check("deny node process.env.GH_TOKEN", runCmd('node -p "process.env.GH_TOKEN"'), "deny");
  check(
    "deny powershell -EncodedCommand gh auth token",
    runCmd(`powershell -NoProfile -EncodedCommand ${Buffer.from("gh auth token", "utf16le").toString("base64")}`),
    "deny"
  );

  // === VerifySpec object support & CLI subprocess stdout ===
  check(
    "fast_apply_edits VerifySpec safe",
    evaluateHookPayload(
      { toolCall: { name: "mcp_agy-fast_fast_apply_edits", args: { verify: { command: "npm test" } } } },
      DEFAULT_POLICY
    ),
    null
  );
  check(
    "fast_apply_edits VerifySpec git push -f",
    evaluateHookPayload(
      { toolCall: { name: "mcp_agy-fast_fast_apply_edits", args: { verify: { command: "git push -f origin main" } } } },
      DEFAULT_POLICY
    ),
    "force_ask"
  );

  const guardPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "pre-tool-guard.mjs");
  const guardEnv = { ...process.env, AGY_GITHUB_GUARD_TEST: "" };
  const outNormal = execFileSync(process.execPath, [guardPath], {
    input: JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: "node -v" } }, cwd: process.cwd() }),
    encoding: "utf8",
    env: guardEnv,
  });
  assert.equal(outNormal, '{"decision":"allow"}', `CLI normal stdout mismatch: ${outNormal}`);
  passed++;

  const outEmpty = execFileSync(process.execPath, [guardPath], {
    input: "",
    encoding: "utf8",
    env: guardEnv,
  });
  assert.equal(outEmpty, '{"decision":"allow"}', `CLI empty stdout mismatch: ${outEmpty}`);
  passed++;

  const hooksCfg = JSON.parse(fs.readFileSync(path.resolve(guardPath, "..", "..", "hooks.json"), "utf8"));
  const hookCmd = hooksCfg["agy-github-safety-guard"].PreToolUse[0].hooks[0].command;
  assert.doesNotMatch(hookCmd, /[$%!<>|&`\\]/);
  const shellRes = spawnSync(hookCmd, {
    cwd: tmpRoot,
    env: { ...guardEnv, PLUGIN_ROOT: path.resolve(guardPath, "..", ".."), AGY_PLUGIN_ROOT: "", GEMINI_HOME: "" },
    shell: true,
    input: JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: "gh auth token" } }, cwd: tmpRoot }),
    encoding: "utf8",
    windowsHide: true,
    timeout: 5000,
  });
  assert.equal(shellRes.status, 0, `shell hook failed: ${shellRes.stderr}`);
  assert.equal(JSON.parse(shellRes.stdout.trim()).decision, "deny");
  passed++;

  console.log(`ALL ${passed} GUARDRAIL TESTS PASSED.`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
