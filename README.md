<div align="center">

<img src="./assets/logo.svg" width="84" height="84" alt="Worktree Review Logo" />

# Antigravity Worktree Review

**Multi-repository & custom `git worktree` review side panel for Antigravity App.**

<p>
  <a href="https://github.com/sleep9ull/antigravity-worktree-review/releases"><img src="https://img.shields.io/github/v/release/sleep9ull/antigravity-worktree-review?style=flat-square&color=4F46E5" alt="Release" /></a>
  <a href="https://github.com/modelcontextprotocol/ext-apps"><img src="https://img.shields.io/badge/MCP-App-10B981?style=flat-square" alt="MCP App" /></a>
  <img src="https://img.shields.io/badge/Antigravity-v2.34%2B-6366F1?style=flat-square" alt="Antigravity v2.34+" />
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 20" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/sleep9ull/antigravity-worktree-review?style=flat-square&color=3B82F6" alt="License: MIT" /></a>
  <a href="https://github.com/sleep9ull/antigravity-worktree-review/stargazers"><img src="https://img.shields.io/github/stars/sleep9ull/antigravity-worktree-review?style=flat-square&logo=github" alt="GitHub Stars" /></a>
</p>

<p>
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="#key-features">Features</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#project-structure--development">Development</a>
</p>

</div>

---

<p align="center">
  <img src="./assets/preview.jpg" width="780" alt="Antigravity Worktree Review — Multi-Repo & Custom Worktree Dashboard" />
</p>

When working across multiple repos in one conversation—or creating `git worktree` checkouts outside Antigravity's default conventions—the built-in Review panel often misses those directories. **Worktree Review** (`worktree-review`) integrates into **Overview > Plugins > Worktree Review** (and the side-panel `+` menu), automatically discovers all worktrees touched by the active session, and delivers a unified Git & PR review workflow.

---

## Key Features

- **Three-Layer Automatic Worktree Discovery**
  1. **Real-Time Lifecycle Hooks (`SessionStart` / `PostToolUse` / `Stop`)**: Captures file edits, reads, writes, and shell working directories (`cd`, `git -C`, `git worktree add`, etc.) with millisecond overhead without blocking the agent loop.
  2. **Session Transcript Backfill**: Parses historical `transcript.jsonl` records so prior worktrees and paths referenced in the conversation are surfaced immediately.
  3. **Agent Collaboration (`rules/AGENTS.md` + `register_worktrees`)**: Automatically instructs agents to register newly created or non-standard Git worktree paths as soon as they are used.

- **Layered Multi-Repo & Worktree Dashboard**
  - Auto-follows the active session when you switch conversations, groups sessions by project (`●` indicates actively running sessions), silently refreshes when a conversation turn stops, and provides a **`Refresh`** button to rescan status, PRs, and active session alignment.
  - **Compact Collapsed Rows by Default**: Shows repo name, `worktree` / `main repo` badge, compact color-coded GitHub PR pill (`#143` for Open / Merged / Closed / Draft), and non-zero `+added -deleted` stats—click any row or **`Expand All` / `Collapse All`** in the header to inspect details.
  - **Clean Expanded Layout**: Displays `~`-abbreviated click-to-copy full worktree paths, branch status (`↑ahead ↓behind`), PR status with CI check counts and review decisions (click to open on GitHub), conflict alerts, and direct **`Pull` / `Actions ▾`** controls.
  - **Diff Mode Switcher & Base Branch Picker**: Use the top-right hamburger menu to switch between **`Uncommitted`** (working tree vs. `HEAD`, showing a `staged (N)` group when staged changes exist) and **`Branch`** (working tree vs. `merge-base` of the base branch); click any card's **`vs <branch> ▾`** badge to search and align that worktree against a custom remote or local base branch (e.g. `origin/feat/3.1.0`), persisted per worktree for Branch diff, `Pull`, and `Merge`.
  - **Antigravity-Style File-Type Icons**: Recognizes file types (TypeScript, React, JavaScript, Markdown, Go, Python, Rust, Protobuf/IDL, JSON, Shell, SQL, Docker, Git, config, images, etc.) cleanly without noisy status letter tags.

- **Interactive Git Workflows & 2-Tier Diff Viewer**
  - Supports **Stage All / Unstage All**, **Commit** (with optional *Include unstaged* and *Amend*), **Push**, **Pull**, **Pull (Rebase)**, **Fetch**, **Merge base branch**, **Abort Merge**, **Stash / Pop Stash**, and **Pin / Ignore** via the card **`Actions ▾`** menu.
  - Clean 2-tier **Stacked / Split** diff viewer displaying repo breadcrumb navigation, **`Open ↗`** (opens the source file in Antigravity's native side editor), human-readable **`Lines X–Y`** hunk separators (with raw Git `@@ ... @@` on hover), and color-coded `+`/`-` prefixes.
  - Hover any diff line and click **`+`** to write **inline review comments**, then click **Attach to Prompt** or **Send to Chat** in the comment tray to hand feedback directly back to the agent.

- **Silent Self-Update Checker (Release-Based)**
  - Automatically checks GitHub release tags (`vX.Y.Z`) in the background when opening the panel, returning to the tab, or clicking **`Refresh`**.
  - A subtle bottom-left capsule displays **`v0.1.3 · up to date`** normally and switches to a clickable **`↑ update vX.Y.Z`** pill whenever a newer release tag is published (fast-forwards to the release tag + automatic rebuild).

---

## Installation

> **Requirements**: Antigravity App (`v2.34.0+`), Node.js `>= 20`, and `git`. Displaying GitHub PR badges also requires [`gh` CLI](https://cli.github.com/) (`gh auth login`).

### Option 1: One-Line Installer (Recommended)

Run the following command in your terminal to clone into `~/.gemini/config/plugins/worktree-review`, install dependencies, and build both the MCP server and single-file UI bundle:

```bash
curl -fsSL https://raw.githubusercontent.com/sleep9ull/antigravity-worktree-review/main/install.sh | bash
```

> Re-running the same command pulls the latest changes and rebuilds.

### Option 2: Manual Clone

```bash
git clone https://github.com/sleep9ull/antigravity-worktree-review.git ~/.gemini/config/plugins/worktree-review
cd ~/.gemini/config/plugins/worktree-review
npm run setup
```

### Option 3: Local Development (Symlinked Clone)

```bash
git clone https://github.com/sleep9ull/antigravity-worktree-review.git
cd antigravity-worktree-review
npm run setup
npm run link:plugin
```

---

## Usage

1. **Open the Panel**: Open **Overview > Plugins > Worktree Review** from the top-right of a conversation, pick **Worktree Review** from the side-panel **`+`** menu, or ask the agent to open it.
2. **Switch Sessions & Diff Mode**:
   - The active session is selected automatically on open and **`Refresh`**; switch sessions via the top dropdown.
   - Toggle **`Uncommitted`** / **`Branch`** diff mode from the hamburger menu (`≡`), and click any repo row or **`Expand All` / `Collapse All`** to inspect changed files.
3. **Inspect Diffs & Send Feedback**:
   - Click any file row to open its diff viewer (`Stacked` or `Split`), use **`Open ↗`** to jump to the native file tab, or add line-level comments (`Attach to Prompt` / `Send to Chat`).
4. **Stay Up to Date**:
   - When a new release is published, click **`↑ update vX.Y.Z`** in the bottom-left capsule. If backend server files changed, restart the MCP server under **Customizations > Installed > Worktree Review > MCP > Restart** and reopen the panel.

---

## Project Structure & Development

```text
antigravity-worktree-review/
├── plugin.json                         # Antigravity plugin manifest
├── mcp_config.json                     # stdio MCP Server config
├── hooks.json                          # SessionStart / PostToolUse / Stop lifecycle hooks
├── install.sh                          # One-line install / update script
├── assets/logo.svg                     # Plugin icon
├── rules/AGENTS.md                     # Agent rules for multi-repo & custom worktree registration
├── scripts/track-hook.ts               # Lightweight lifecycle hook logger (TypeScript)
├── server/                             # MCP Server (discovery, git, gh PR, updater, storage)
├── web/                                # React + Vite + vite-plugin-singlefile UI bundle
│   └── src/components/
│       ├── HeaderBar.tsx
│       ├── WorktreeCard.tsx
│       ├── FileTypeIcon.tsx
│       ├── DiffViewer.tsx
│       └── CommentTray.tsx
├── dist/                               # Compiled server & hook output (`tsc`)
└── test/                               # End-to-end integration tests (real multi-repo + MCP stdio)
```

Common development scripts:

```bash
# Typecheck backend + frontend
npm run typecheck

# Full build (server TS -> dist/ + single-file UI -> web/dist/app.html)
npm run build

# Rebuild frontend single-file bundle only
npm run build:web

# Rebuild server TypeScript only
npm run build:server

# Run end-to-end integration tests
npm test
```

- **UI Hot Reload**: The MCP server reads `web/dist/app.html` dynamically on every panel open—after `npm run build:web`, simply close and reopen the Worktree Review tab.
- **Server Reload**: After `npm run build:server` (or `npm run build`), restart the server via **Customizations > Installed > Worktree Review > MCP > Restart**.

---

## Uninstall

```bash
rm -rf ~/.gemini/config/plugins/worktree-review
```

## License

[MIT](./LICENSE)
