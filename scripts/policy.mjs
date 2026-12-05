// Shared policy loader and home directory helpers for agy-github (zero side effects on import).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_POLICY = {
  protectedBranches: ["main", "master", "prod", "production", "release"],
  confirmProtectedBranchWrite: true,
  confirmPullRequestMerge: true,
  confirmRepoVisibilityChange: true,
  confirmRepoDeleteOrTransfer: true,
  confirmForcePushAndRefDelete: true,
  confirmSecretsAndSecurity: true,
  confirmPublicRelease: true,
  blockTokenExfiltration: true,
};

export function getHomeDir() {
  if (process.platform === "win32") {
    const driveHome =
      process.env.HOMEDRIVE && process.env.HOMEPATH
        ? `${process.env.HOMEDRIVE}${process.env.HOMEPATH}`
        : "";
    return process.env.USERPROFILE || driveHome || process.env.HOME || os.homedir();
  }
  return process.env.HOME || process.env.USERPROFILE || os.homedir();
}

export function loadUserPolicyOverrides() {
  const overrides = {};
  const candidates = [];
  if (process.env.PLUGIN_DATA) {
    candidates.push(path.join(process.env.PLUGIN_DATA, "policy.json"));
  }
  const geminiHome = process.env.GEMINI_HOME?.trim();
  const cfgBase = geminiHome
    ? path.join(path.resolve(geminiHome), "config")
    : path.join(getHomeDir(), ".gemini", "config");
  candidates.push(path.join(cfgBase, "agy-github-policy.json"));

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          Object.assign(overrides, parsed);
        }
      }
    } catch {
      // Ignore malformed user policy files; keep safe defaults
    }
  }
  return overrides;
}

export function loadPolicy(policyOverride = null) {
  const merged = { ...DEFAULT_POLICY, ...loadUserPolicyOverrides() };
  if (policyOverride && typeof policyOverride === "object" && !Array.isArray(policyOverride)) {
    Object.assign(merged, policyOverride);
  }
  if (!Array.isArray(merged.protectedBranches)) {
    merged.protectedBranches = [...DEFAULT_POLICY.protectedBranches];
  }
  return merged;
}
