import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function globMatchesAny(pattern) {
  const normalized = pattern.replace(/\\/g, "/");
  if (!normalized.includes("*")) {
    return fs.existsSync(path.join(ROOT, normalized));
  }
  const dirPart = normalized.slice(0, normalized.lastIndexOf("/"));
  const extPart = normalized.slice(normalized.lastIndexOf("*"));
  const targetDir = path.join(ROOT, dirPart);
  if (!fs.existsSync(targetDir)) return false;
  return fs.readdirSync(targetDir).some((f) => f.endsWith(extPart.slice(1)));
}

test("1. Repository contains zero emails, secret tokens, private keys, or personal machine paths", () => {
  const files = walkFiles(ROOT);
  const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  const tokenRe = new RegExp(
    "\\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,})\\b"
  );
  const pemHeader = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
  const rsaHeader = ["-----BEGIN RSA ", "PRIVATE KEY-----"].join("");
  const sshHeader = ["-----BEGIN OPENSSH ", "PRIVATE KEY-----"].join("");
  const winUserRe = /[A-Za-z]:\\Users\\([A-Za-z0-9_.-]+)/gi;
  const posixUserRe = /(?:^|[\s"'`])\/(?:Users|home)\/([A-Za-z0-9_.-]+)/g;
  const allowedPlaceholders = new Set(["alice", "public", "default", "runner", "ubuntu", "user"]);
  const staleOwnerRe = new RegExp(["\\b(?:", "ink", "white", "|", "INK", "-Q", ")\\b"].join(""), "i");

  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    const content = fs.readFileSync(file, "utf8");

    assert.equal(emailRe.test(content), false, `Found email address in ${rel}`);
    assert.equal(tokenRe.test(content), false, `Found secret token literal in ${rel}`);
    assert.equal(staleOwnerRe.test(content), false, `Found stale template owner identifier in ${rel}`);
    assert.equal(content.includes(pemHeader), false, `Found private key header in ${rel}`);
    assert.equal(content.includes(rsaHeader), false, `Found RSA private key header in ${rel}`);
    assert.equal(content.includes(sshHeader), false, `Found OpenSSH private key header in ${rel}`);

    for (const m of content.matchAll(winUserRe)) {
      assert.ok(
        allowedPlaceholders.has(m[1].toLowerCase()),
        `Found non-placeholder Windows user path '${m[0]}' in ${rel}`
      );
    }
    for (const m of content.matchAll(posixUserRe)) {
      assert.ok(
        allowedPlaceholders.has(m[1].toLowerCase()),
        `Found non-placeholder POSIX user path '${m[0]}' in ${rel}`
      );
    }
  }
});

test("2. Plugin manifest, MCP config, hooks, package files, logo, and skill pass strict completeness checks", () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, "plugin.json"), "utf8"));
  const allowedKeys = new Set([
    "$schema",
    "name",
    "displayName",
    "version",
    "description",
    "logo",
    "suggestedPrompts",
    "author",
    "homepage",
    "repository",
    "license",
    "keywords",
    "disabled",
  ]);
  for (const k of Object.keys(plugin)) {
    assert.ok(allowedKeys.has(k), `Unexpected plugin.json top-level key '${k}'`);
  }
  assert.equal(plugin.name, "agy-github");
  assert.ok(plugin.displayName && plugin.version && plugin.description);
  assert.equal(plugin.license, "MIT");
  assert.ok(Array.isArray(plugin.suggestedPrompts) && plugin.suggestedPrompts.length === 3);

  const logoPath = path.join(ROOT, plugin.logo);
  assert.ok(fs.existsSync(logoPath), `Missing logo: ${plugin.logo}`);
  const svg = fs.readFileSync(logoPath, "utf8");
  assert.match(svg, /viewBox="0 0 128 128"/);

  const mcp = JSON.parse(fs.readFileSync(path.join(ROOT, "mcp_config.json"), "utf8"));
  const srv = mcp.mcpServers?.github;
  assert.ok(srv && srv.command === "node" && Array.isArray(srv.args));
  const entryRel = srv.args[0].replace(/^\$\{PLUGIN_ROOT\}\//, "");
  assert.ok(fs.existsSync(path.join(ROOT, entryRel)), `Missing MCP entrypoint: ${entryRel}`);

  const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, "hooks.json"), "utf8"));
  const hookCmd = hooks["agy-github-safety-guard"]?.PreToolUse?.[0]?.hooks?.[0]?.command;
  assert.ok(typeof hookCmd === "string" && hookCmd.length > 0);
  assert.doesNotMatch(hookCmd, /[$%!<>|&`\\]/);
  assert.ok(fs.existsSync(path.join(ROOT, "scripts", "pre-tool-guard.mjs")));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.name, "agy-github");
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0);
  for (const fileEntry of pkg.files || []) {
    assert.ok(globMatchesAny(fileEntry), `package.json files pattern matches nothing: ${fileEntry}`);
  }

  const skillPath = path.join(ROOT, "skills", "github", "SKILL.md");
  assert.ok(fs.existsSync(skillPath));
  const skillText = fs.readFileSync(skillPath, "utf8");
  assert.match(skillText, /^---\r?\nname:\s*github\r?\ndescription:/);

  assert.ok(fs.existsSync(path.join(ROOT, "rules", "AGENTS.md")));
  assert.ok(fs.existsSync(path.join(ROOT, "CONTRIBUTING.md")));
  assert.ok(fs.existsSync(path.join(ROOT, "LICENSE")));
  assert.ok(fs.existsSync(path.join(ROOT, "SECURITY.md")));
  assert.ok(fs.existsSync(path.join(ROOT, "CHANGELOG.md")));
  assert.ok(fs.existsSync(path.join(ROOT, "README.md")));
  assert.ok(fs.existsSync(path.join(ROOT, "README.zh-CN.md")));

  const assetsDir = path.join(ROOT, "assets");
  const svgFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".svg"));
  assert.ok(svgFiles.length >= 7, "Expected adaptive Light/Dark logo and architecture SVGs");
  for (const sf of svgFiles) {
    const rawSvg = fs.readFileSync(path.join(assetsDir, sf), "utf8").trim();
    assert.ok(rawSvg.startsWith("<svg"), `${sf} must start with <svg`);
    assert.ok(rawSvg.endsWith("</svg>"), `${sf} must end with </svg>`);
  }

  for (const docName of ["README.md", "README.zh-CN.md"]) {
    const docText = fs.readFileSync(path.join(ROOT, docName), "utf8");
    for (const m of docText.matchAll(/(?:\]\(|src="|srcset=")([^)"#\s]+)(?:[#"][^)"\s]*)?[)"]/g)) {
      const target = m[1];
      if (/^(?:https?:|mailto:|file:|#)/i.test(target)) continue;
      assert.ok(fs.existsSync(path.join(ROOT, target)), `${docName} broken relative reference: ${target}`);
    }
  }
});
