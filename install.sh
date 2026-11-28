#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/sleep9ull/antigravity-worktree-review.git"
PLUGINS_ROOT="${HOME}/.gemini/config/plugins"
PLUGIN_DIR="${PLUGINS_ROOT}/worktree-review"

log() { printf '[worktree-review] %s\n' "$*"; }
warn() { printf '[worktree-review] WARNING: %s\n' "$*" >&2; }
die() { printf '[worktree-review] ERROR: %s\n' "$*" >&2; exit 1; }

command -v git >/dev/null 2>&1 || die "git is required."
command -v node >/dev/null 2>&1 || die "Node.js (>= 20) is required."
command -v npm >/dev/null 2>&1 || die "npm is required."

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "${NODE_MAJOR}" -lt 20 ]; then
  die "Node.js >= 20 is required (found v$(node -v))."
fi

if ! command -v gh >/dev/null 2>&1; then
  warn "GitHub CLI (gh) not found. Git status & diffs will work, but PR badges require gh."
elif ! gh auth status >/dev/null 2>&1; then
  warn "GitHub CLI (gh) is not authenticated. Run 'gh auth login' to enable PR badges."
fi

mkdir -p "${PLUGINS_ROOT}"

if [ -L "${PLUGIN_DIR}" ] || [ -d "${PLUGIN_DIR}" ]; then
  if [ -d "${PLUGIN_DIR}/.git" ] || git -C "${PLUGIN_DIR}" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    ORIGIN_URL="$(git -C "${PLUGIN_DIR}" remote get-url origin 2>/dev/null || true)"
    if [[ "${ORIGIN_URL}" == *"sleep9ull/antigravity-worktree-review"* ]]; then
      if [ -z "$(git -C "${PLUGIN_DIR}" status --porcelain)" ]; then
        log "Updating existing installation at ${PLUGIN_DIR}..."
        git -C "${PLUGIN_DIR}" pull --ff-only
      else
        warn "Local modifications detected in ${PLUGIN_DIR}; skipping git pull."
      fi
    else
      die "${PLUGIN_DIR} already exists and points to a different repository (${ORIGIN_URL}). Move or remove it first."
    fi
  else
    die "${PLUGIN_DIR} already exists and is not a git clone of antigravity-worktree-review. Please back it up or remove it first."
  fi
elif [ -e "${PLUGIN_DIR}" ]; then
  die "${PLUGIN_DIR} already exists as a file. Please remove it first."
else
  log "Cloning ${REPO_URL} into ${PLUGIN_DIR}..."
  git clone "${REPO_URL}" "${PLUGIN_DIR}"
fi

log "Installing dependencies and building MCP App UI..."
cd "${PLUGIN_DIR}"
npm install
npm --prefix web install
npm --prefix web run build

if [ -n "${ANTIGRAVITY_LS_ADDRESS:-}" ] && [ -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ]; then
  curl -sf -H "Content-Type: application/json" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{"serverName": "worktree-review_worktree-review"}' \
    "http://${ANTIGRAVITY_LS_ADDRESS}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" >/dev/null 2>&1 || true
fi

echo ""
log "Installation complete!"
echo "  1. Open Antigravity App and click Overview > Plugins > Worktree Review (or the '+' menu in the side panel)."
echo "  2. If upgrading an already-running session, go to Customizations > Installed > Worktree Review > MCP > Restart."
echo ""
