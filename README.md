# Antigravity Worktree Review (`worktree-review`)

一个专为 **Antigravity App** 打造的 **MCP App** 侧边栏插件，用于在单个 Antigravity Session 中同时管理多个 Git 仓库与**非规范路径的自定义 `git worktree`**。

当你在同一个会话中跨越多个仓库工作，或者把 `git worktree` 创建在 Antigravity 默认约定目录之外时，原生 **Review** 面板往往无法捕获这些目录的改动。**Worktree Review** 挂载在会话右上角 **Overview > Plugins > Worktree Review**（以及侧边栏 `+` 菜单），自动追踪当前 Session 触达的所有真实 Worktree 路径，提供统一的多仓 Diff 查看、Git 操作与 GitHub PR 状态展示。

---

## 核心特性

- **三层自动探测非规范路径 Worktree**
  1. **实时 Lifecycle Hooks（`SessionStart` / `PostToolUse` / `Stop`）**：毫秒级记录文件编辑、读写及终端命令中出现的工作目录（`cd`、`git -C`、`git worktree add` 等），不阻塞 Agent 主循环。
  2. **Session Transcript 回溯**：自动解析会话历史 `transcript.jsonl`，补充安装插件前的历史会话记录与对话中提到的路径。
  3. **显式固定（Pin）与规则协同**：内置 Agent 规则提示（`rules/AGENTS.md`）+ 面板底部 **`Add Worktree Manually`** 入口，支持随时手动绑定任意自定义路径，并自动识别 linked worktree（`worktree` / `main repo` 标签）与所属主仓库名。
- **多仓库 & Worktree 聚合看板**
  - 默认自动校准并显示当前最新活跃 Session，顶部支持按项目切换会话并通过 **`Refresh`** 手动刷新与重新校准当前 Session；
  - 支持 **`Normal | Minimal`** 视图切换（`Minimal` 极简模式下每个仓库折叠精简为单行：`repo name` + `worktree`/`main repo` + `+/-`，点击仓库名仍可展开文件列表）；
  - 分支旁实时显示文件级 Git 状态胶囊（`staged`、`unstaged`、`untracked`、`conflict`）、Upstream `↑ahead ↓behind` 与 `+added -deleted` 统计；
  - 支持 **`Uncommitted`**（Staged / Changes / Untracked，支持折叠）与 **`Branch`**（基于 `merge-base` 对比主干分支）模式切换。
- **GitHub PR 状态集成**
  - 通过本地 `gh` CLI 异步拉取每个 repo 当前分支的 PR 编号、状态（Open / Draft / Merged / Closed）、CI Checks 通过率与 Review 结论；点击胶囊即可在浏览器打开对应 PR。
- **完整交互式 Git 操作与代码 Review**
  - 单文件 / 全量 **Stage / Unstage**、带二次确认的 **Discard**、支持 Include unstaged 与 Amend 的 **Commit**、**Push**（自动处理首次 `-u origin <branch>`）、**Pull** 与常用 **Actions** 菜单；
  - **Stacked / Split** 双视图 Diff 查看器，支持一键在 Antigravity 原生侧边栏编辑器中打开源文件（`Open ↗`）；
  - 支持在 Diff 任意行添加 **行级 Review 评论**，一键 **Attach to Prompt**（挂载到下一条消息上下文）或 **Send to Chat** 直接发给 Agent 修改。

---

## 最方便的三种安装方法

> **环境要求**：Antigravity App（`v2.34.0+`）、Node.js `>= 20`、`git`；如需显示 GitHub PR 状态，需安装并登录 [`gh` CLI](https://cli.github.com/)（`gh auth login`）。

### 方式一：一键脚本安装（最推荐）

在终端直接运行以下命令，自动克隆仓库到 `~/.gemini/config/plugins/worktree-review`、安装依赖并构建前端单文件包：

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

### 方式三：本地开发模式（Clone 到开发目录并软链）

如果你希望把源码放在自己的开发目录持续修改、提交 PR，同时让 Antigravity 实时生效：

```bash
git clone https://github.com/sleep9ull/antigravity-worktree-review.git
cd antigravity-worktree-review
npm run setup
npm run link:plugin
```

---

## 使用指南

1. **打开面板**：在 Antigravity 对话右上角点击 **Overview > Plugins > Worktree Review**（或点击侧边栏标签页右侧的 **`+`** 菜单选择 **Worktree Review**），也可以在对话中直接让 Agent 打开（例如输入 `用 Worktree Review 查看当前 session 的改动`）。
2. **切换与手动添加 Worktree**：
   - 打开或点击 **`Refresh`** 时会自动定位最新活跃 Session；也可通过顶部下拉框切换任意历史或运行中的 Session。
   - 如果某个自定义目录尚未被自动捕获，点击右下角 **`Add Worktree Manually`** 粘贴路径即可立即绑定。
3. **行级评论联动**：在任意文件的 Diff 中悬停代码行点击 `+` 写下反馈，底部浮栏可选择 **Attach to Prompt** 附着到输入框，或 **Send to Chat** 直接发送给 Agent 执行修改。

> **提示**：如果是首次安装且 Antigravity 已经在运行，在 **Customizations > Installed > Worktree Review > MCP** 中点击 **Restart**（或新开会话）即可立即生效。

---

## 目录结构与开发调试

```text
antigravity-worktree-review/
├── plugin.json             # Antigravity 插件元信息
├── mcp_config.json         # stdio MCP Server 配置
├── hooks.json              # SessionStart / PostToolUse / Stop 生命周期钩子
├── install.sh              # 一键安装 / 更新脚本
├── assets/logo.svg         # 插件图标
├── rules/AGENTS.md         # 引导 Agent 协同登记自定义 worktree 的规则
├── scripts/track-hook.ts   # 零依赖毫秒级 Hook 记录器 (TypeScript)
├── server/                 # TypeScript MCP Server（探测、Git、gh PR、状态持久化）
├── web/                    # React + Vite + vite-plugin-singlefile 单文件 MCP App UI
├── dist/                   # tsc 编译输出（MCP Server 与 Hook 入口）
└── test/                   # TypeScript 端到端集成测试（真实多仓库 + 独立路径 worktree + MCP stdio）
```

常用开发命令：

```bash
# 全量类型检查（后端 + 前端）
npm run typecheck

# 全量构建（后端 TS -> dist/ + 前端 bundle -> web/dist/app.html）
npm run build

# 仅重新编译前端单文件 bundle (web/dist/app.html)
npm run build:web

# 运行端到端集成测试
npm test
```

- **UI 热更新**：MCP Server 每次打开视图都会实时读取 `web/dist/app.html`，修改前端后只需执行 `npm run build:web` 并关闭重开侧边栏 Tab 即可生效，无需重启 Server。
- **Server 热更新**：修改 `server/` 代码后执行 `npm run build:server`，再在 Antigravity 的 **Customizations > Installed > Worktree Review > MCP > ⋮ > Restart** 重启 MCP Server 即可。

---

## 卸载

```bash
rm -rf ~/.gemini/config/plugins/worktree-review
```

## License

[MIT](./LICENSE)
