<div align="center">

<img src="./assets/logo.svg" width="84" height="84" alt="Worktree Review Logo" />

# Antigravity Worktree Review

**专为 Antigravity App 打造的多仓库与自定义 `git worktree` 侧边栏 Review 插件。**

<p>
  <a href="https://github.com/sleep9ull/antigravity-worktree-review/releases"><img src="https://img.shields.io/github/v/release/sleep9ull/antigravity-worktree-review?style=flat-square&color=4F46E5" alt="Release" /></a>
  <a href="https://github.com/modelcontextprotocol/ext-apps"><img src="https://img.shields.io/badge/MCP-App-10B981?style=flat-square" alt="MCP App" /></a>
  <img src="https://img.shields.io/badge/Antigravity-v2.34%2B-6366F1?style=flat-square" alt="Antigravity v2.34+" />
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 20" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/sleep9ull/antigravity-worktree-review?style=flat-square&color=3B82F6" alt="License: MIT" /></a>
  <a href="https://github.com/sleep9ull/antigravity-worktree-review/stargazers"><img src="https://img.shields.io/github/stars/sleep9ull/antigravity-worktree-review?style=flat-square&logo=github" alt="GitHub Stars" /></a>
</p>

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p>
  <a href="#核心特性">核心特性</a> ·
  <a href="#安装方法">安装方法</a> ·
  <a href="#使用指南">使用指南</a> ·
  <a href="#目录结构与开发调试">开发调试</a>
</p>

</div>

---

<p align="center">
  <img src="./assets/preview.jpg" width="780" alt="Antigravity Worktree Review — 多仓库与自定义 Worktree 审查看板" />
</p>

当你在同一个会话中跨越多个仓库开发，或把 `git worktree` 创建在 Antigravity 默认约定目录之外时，原生 **Review** 面板往往无法捕获这些目录的改动。**Worktree Review**（`worktree-review`）挂载在会话右上角 **Overview > Plugins > Worktree Review**（以及侧边栏 `+` 菜单），自动追踪当前 Session 触达的所有 Worktree，提供统一的多仓 Diff 查看、Git 操作与 GitHub PR 状态展示。

---

## 核心特性

- **三层自动探测非规范路径 Worktree**
  1. **实时 Lifecycle Hooks（`SessionStart` / `PostToolUse` / `Stop`）**：毫秒级记录文件编辑、读写及终端命令中出现的工作目录（`cd`、`git -C`、`git worktree add` 等），不阻塞 Agent 主循环。
  2. **Session Transcript 回溯**：自动解析会话历史 `transcript.jsonl`，补充安装插件前的历史会话记录与对话中提到的路径。
  3. **规则与显式注册协同（`rules/AGENTS.md` + `register_worktrees`）**：通过内置规则引导 Agent 在创建或切换到自定义 Git worktree 时主动登记，并自动识别 linked worktree（`worktree` / `main repo` 标签）与所属主仓库名。

- **清晰分层的开发看板与文件视图**
  - 切换对话时自动跟随最新活跃 Session，顶部下拉框按项目分组显示会话（运行中会话带有 `●` 标记）；每次对话轮次停止（`Stop`）时自动静默刷新，同时支持通过 **`Refresh`** 手动刷新仓库状态、PR 与当前会话对齐。
  - **默认单行紧凑折叠**：展示仓库名称、`worktree` / `main repo` 标签、紧凑的彩色 PR 状态徽章（如 Open 绿 / Merged 紫 / Closed 红 / Draft 灰的 `#143` 徽章）以及非零 `+added -deleted` 统计；点击任意标题行或顶部 **`Expand All` / `Collapse All`** 即可展开详情。
  - **去噪的展开视图**：无边框展示 `~` 缩写的可点击复制路径、分支信息与上游领先/落后计数（`↑ahead ↓behind`）、完整 PR 状态与 CI 通过数（点击在浏览器打开）、冲突提醒，以及轻量化的 **`Pull` / `Actions ▾`** 操作区。
  - **Diff 模式菜单与自定义基线分支**：通过顶部汉堡菜单（`≡`）在 **`Uncommitted`**（工作区对比 `HEAD`，存在暂存改动时展示 `staged (N)` 分组）与 **`Branch`**（对比基线分支 `merge-base`）之间切换；在 Branch 模式下可直接点击卡片上的 **`vs <branch> ▾`** 标签，搜索并切换该 worktree 对齐的远程或本地基线分支（如 `origin/feat/3.1.0`），同步生效于 Branch Diff、`Pull` 与 `Merge` 并按 worktree 持久化。
  - **Antigravity 风格文件类型图标**：基于文件名与扩展名展示清晰的矢量文件类型图标（支持 TypeScript、React、JavaScript、Markdown、Go、Python、Rust、Protobuf/IDL、JSON、Shell、SQL、Docker、Git、配置、图片等），已删除文件以删除线弱化区分。

- **完整 Git 操作流与双栏/堆叠 Diff 查看器**
  - 通过卡片内 **`Actions ▾`** 菜单与快捷按钮支持 **Stage All / Unstage All**、**Commit**（支持 *Include unstaged* 与 *Amend*）、**Push**、**Pull**、**Pull (Rebase)**、**Fetch**、**Merge base branch**、**Abort Merge**、**Stash / Pop Stash** 以及 **Pin / Ignore** 管理。
  - 两层式 **Stacked / Split** Diff 视图：顶部为轻量化导航（`← Files`、仓库名、模式标识与 **`Open ↗`** 在 Antigravity 编辑器侧栏打开源文件）及带图标的文件名与增删统计；代码区域使用简洁直观的 **`Lines X–Y`** 块定位分隔头（悬停可查看原始 `@@ ... @@`）与色标 `+`/`-` 前缀。
  - 悬停任意代码行点击 **`+`** 添加 **行级 Review 评论**，并通过底部评论栏一键 **Attach to Prompt** 或 **Send to Chat** 发回 Agent 执行修改。

- **静默自动检测 Release 与左下角胶囊升级**
  - 在打开面板、切回标签页或点击 **`Refresh`** 时自动在后台对比 GitHub Release 版本标签（`vX.Y.Z`），日常文档或未发版提交不会频繁打扰。
  - 面板左下角提供圆角胶囊状态按钮：平时显示 **`v0.1.3 · up to date`**，检测到新版本发布时自动切换为可点击的 **`↑ update vX.Y.Z`** 胶囊，点击即可更新到对应发行版本并重新构建。

---

## 安装方法

> **环境要求**：Antigravity App（`v2.34.0+`）、Node.js `>= 20`、`git`；如需展示 GitHub PR 状态，需安装并登录 [`gh` CLI](https://cli.github.com/)（`gh auth login`）。

### 方式一：一键脚本安装（最推荐）

在终端直接运行以下命令，自动克隆仓库到 `~/.gemini/config/plugins/worktree-review`、安装依赖并编译服务端与前端单文件包：

```bash
curl -fsSL https://raw.githubusercontent.com/sleep9ull/antigravity-worktree-review/main/install.sh | bash
```

> 重复运行同一条命令即可更新到最新版本并重新构建。

### 方式二：手动克隆安装

```bash
git clone https://github.com/sleep9ull/antigravity-worktree-review.git ~/.gemini/config/plugins/worktree-review
cd ~/.gemini/config/plugins/worktree-review
npm run setup
```

### 方式三：本地开发模式（软链调试）

如果你希望把源码放在自己的开发目录持续修改并让 Antigravity 实时生效：

```bash
git clone https://github.com/sleep9ull/antigravity-worktree-review.git
cd antigravity-worktree-review
npm run setup
npm run link:plugin
```

---

## 使用指南

1. **打开面板**：在 Antigravity 对话右上角点击 **Overview > Plugins > Worktree Review**（或侧边栏 **`+`** 菜单选择 **Worktree Review**），也可以在对话中让 Agent 直接打开。
2. **切换会话与查看模式**：
   - 打开面板或点击 **`Refresh`** 时会自动对齐当前最新活跃 Session，也可通过顶部下拉框切换历史或运行中的会话。
   - 在顶部汉堡菜单（`≡`）中切换 **`Uncommitted`** / **`Branch`**，点击任意仓库行或 **`Expand All` / `Collapse All`** 展开查看变动文件。
3. **Diff Review 与行级评论**：
   - 点击任意文件进入 Diff 详情页（支持 **Stacked / Split** 视图），可通过 **`Open ↗`** 在原生编辑器中打开；悬停代码行点击 `+` 撰写评论后，用 **Attach to Prompt** 或 **Send to Chat** 反馈给 Agent。
4. **插件升级**：
   - 当有新版本发布且左下角胶囊变为 **`↑ update vX.Y.Z`** 时点击即可自动拉取并重新构建；若更新包含服务端变动，按提示在 **Customizations > Installed > Worktree Review > MCP > Restart** 重启 MCP 服务并重开面板即可。

---

## 目录结构与开发调试

```text
antigravity-worktree-review/
├── plugin.json                         # Antigravity 插件元信息
├── mcp_config.json                     # stdio MCP Server 配置
├── hooks.json                          # SessionStart / PostToolUse / Stop 生命周期钩子
├── install.sh                          # 一键安装 / 更新脚本
├── assets/logo.svg                     # 插件图标
├── rules/AGENTS.md                     # 引导 Agent 协同登记多仓与自定义 worktree 的规则
├── scripts/track-hook.ts               # 轻量级生命周期 Hook 记录器 (TypeScript)
├── server/                             # MCP Server（探测、Git、gh PR、自更新、状态持久化）
├── web/                                # React + Vite + vite-plugin-singlefile 单文件 MCP App UI
│   └── src/components/
│       ├── HeaderBar.tsx
│       ├── WorktreeCard.tsx
│       ├── FileTypeIcon.tsx
│       ├── DiffViewer.tsx
│       └── CommentTray.tsx
├── dist/                               # tsc 编译输出（MCP Server 与 Hook 入口）
└── test/                               # 端到端集成测试（真实多仓库 + 独立路径 worktree + MCP stdio）
```

常用开发命令：

```bash
# 全量类型检查（后端 + 前端）
npm run typecheck

# 全量构建（后端 TS -> dist/ + 前端 bundle -> web/dist/app.html）
npm run build

# 仅重新编译前端单文件 bundle (web/dist/app.html)
npm run build:web

# 仅重新编译后端 TypeScript (dist/)
npm run build:server

# 运行端到端集成测试
npm test
```

- **UI 热更新**：MCP Server 每次打开视图都会实时读取 `web/dist/app.html`，修改前端后只需执行 `npm run build:web` 并关闭重开侧边栏 Tab 即可生效，无需重启 Server。
- **Server 热更新**：修改 `server/` 代码后执行 `npm run build:server`（或 `npm run build`），再在 Antigravity 的 **Customizations > Installed > Worktree Review > MCP > Restart** 重启 MCP Server 即可。

---

## 卸载

```bash
rm -rf ~/.gemini/config/plugins/worktree-review
```

## 开源协议

[MIT](./LICENSE)
