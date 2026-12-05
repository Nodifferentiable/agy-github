#!/usr/bin/env sh
set -eu

# Authenticate GitHub CLI via browser OAuth (zero plaintext config files),
# configure git HTTPS credential helper, and verify agy-github connectivity.

find_gh() {
  if command -v gh >/dev/null 2>&1; then
    command -v gh
    return 0
  fi
  for candidate in /opt/homebrew/bin/gh /usr/local/bin/gh /usr/bin/gh /snap/bin/gh "${HOME:-}/.local/bin/gh"; do
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

GH_BIN="$(find_gh || true)"
if [ -z "$GH_BIN" ]; then
  echo "Error: GitHub CLI (gh) not found. Install it first (e.g. brew install gh / apt install gh)." >&2
  exit 1
fi

SCRIPT_DIR="$(CDPATH= cd -P "$(dirname "$0")" 2>/dev/null && pwd -P)"

echo "Using GitHub CLI: ${GH_BIN}"
echo "Opening browser for GitHub OAuth login (credentials stored in system keyring/gh)..."

"$GH_BIN" auth login --hostname github.com --git-protocol https --web \
  --scopes "repo,workflow,read:org,gist,project,read:project,notifications,delete_repo"

echo "Configuring git HTTPS credential helper..."
"$GH_BIN" auth setup-git --hostname github.com

echo ""
echo "Running agy-github doctor..."
node "${SCRIPT_DIR}/scripts/mcp-server.mjs" --cli doctor
