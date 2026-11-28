# AGENTS.md

Development invariants and workflows for **Antigravity Worktree Review** (`worktree-review`), an MCP App side-panel plugin for multi-repo and custom-path `git worktree` review.

> **Scope distinction**: This file governs developing this repository. `rules/AGENTS.md` is the runtime rule shipped to end-user Antigravity sessions (`open_worktree_review` / `register_worktrees`)—edit it only when changing end-user agent instructions.

## Git & Authority Boundaries

- **Local-first by default**: After edits, build and verify locally, then stop with changes unstaged. Run `git add`, `git commit`, `git push`, `git tag`, or `gh release` only when the user explicitly requests committing, pushing, or releasing.
- **Batched semantic commits**: When asked to commit, split changes into focused Conventional Commits by concern (`feat`, `fix`, `style`, `docs`, `chore(release)`).
- **Immutable release tags**: Treat pushed `vX.Y.Z` tags as immutable because the self-updater (`server/updater.ts`) compares SemVer tags.

## Architecture & Runtime Invariants

- **Single-file zero-CDN UI**: `web/vite.config.ts` bundles `web/` into one self-contained `web/dist/app.html`. Keep all icons, styles, and scripts inline—external CDN URLs fail the integration test and CSP.
- **Strict TypeScript**: Model external and JSON data with `unknown` + type guards (e.g. `isRecord`) or Zod schemas. Keep `: any` and `as any` out of `server/`, `scripts/`, `web/src/`, and `test/`.
- **Dual wire types**: Keep `server/types.ts` and `web/src/types.ts` in lockstep whenever an MCP tool input or `structuredContent` payload changes.
- **MCP client error handling**: Check `res.isError` on every `app.callServerTool()` response before reading `structuredContent`, and surface actionable guidance if a newly added tool is missing on a stale server process.
- **Fast, fail-silent hooks**: `scripts/track-hook.ts` (`dist/scripts/track-hook.js`) runs on `SessionStart` / `PostToolUse` / `Stop` with a 5s timeout. Use Node built-ins only, target tens of milliseconds, and swallow non-fatal errors so the host agent loop is never blocked.
- **Bilingual documentation**: Keep `README.md` (English default) and `README.zh-CN.md` (Simplified Chinese) aligned when user-facing behavior, badges, or version examples change.

## UI & Antigravity Host Theme Rules

- **Host CSS variable trap**: Antigravity injects `--color-background-secondary` and `--color-border-primary` nearly indistinguishable from `--color-background-primary` in light mode. Derive layered surfaces and control borders from `--bg-primary` and `--text-primary` via `color-mix(in srgb, ...)` (`--surface-chrome`, `--surface-card-header`, `--surface-hover`, `--border-control`, `--border-control-hover` in `web/src/styles.css`) so light and dark themes retain clear contrast.
- **Visual hierarchy**: Preserve single-row collapsed repo cards, borderless `~`-abbreviated click-to-copy worktree paths, inline SVG `<FileTypeIcon />`, regular-weight (`400`) non-zero `+added -deleted` stats without `M`/`U` status letters or per-row action buttons, and 2-tier Diff Viewer headers with `Lines X–Y` hunk labels.

## Local Reload & Verification

- **Frontend-only edits (`web/`)**: Run `npm run typecheck && npm run build:web && npm test`. The running MCP server reads `web/dist/app.html` fresh when the user closes and reopens the Worktree Review tab.
- **Backend/hook edits (`server/`, `scripts/`) or version bumps**: Run `npm run typecheck && npm run build && npm test`, then refresh the running `worktree-review_worktree-review` MCP server via the `RefreshMcpServers` endpoint documented in the `mcp-app-development` skill (load that skill when modifying MCP registration, resources, or refreshing the server).
- **Completion bar**: Every code or style change ends on zero TypeScript errors across root + `web/` and `ALL INTEGRATION TESTS PASSED` from `npm test`.

## Release Checklist (`vX.Y.Z`)

Execute only when the user explicitly requests a release:

1. Bump `"version"` identically in `package.json`, `plugin.json`, and `web/package.json` (build and runtime read `package.json` dynamically; leave fallback literals and test fixtures untouched).
2. Update static version text (e.g. `vX.Y.Z · up to date`) in both `README.md` and `README.zh-CN.md`.
3. Run `npm run typecheck && npm run build && npm test` and confirm `ALL INTEGRATION TESTS PASSED`.
4. Create focused commits ending with `chore(release): bump version to vX.Y.Z`, create an annotated tag `git tag -a vX.Y.Z -m "Release vX.Y.Z"`, and push `main` and `vX.Y.Z`.
5. Publish the release via `gh release create vX.Y.Z` with a concise changelog and compare link (`vPREV...vX.Y.Z`).
6. Refresh the local `worktree-review_worktree-review` MCP server and verify `git status -sb` is clean.
