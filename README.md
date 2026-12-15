# AGY-Git-Save-Point

**Git Save Point for Antigravity (AGY)** —— 从 [dsh-git-save-point](https://github.com/abaabashark/Git-Save-Point) 完整移植的 Antigravity 可视化 Git 助手插件（MCP Server + MCP App + Lifecycle Hooks + Rules）。

让代码版本管理像**游戏存档**一样直观安全：AI 动手改码前自动拍下保护点，随时一键「退回改码前」；配合三视图可视化工作台与严格的确认边界，既能享受 AI 智能提交与冲突解决的效率，又不必担心仓库历史被意外破坏。

---

## ✨ 为什么选择 Git Save Point？

- **AI 改码不再提心吊胆**：每轮 AI 首次调用写入类工具前，生命周期钩子自动在后台拍下安全恢复点（包含工作区磁盘原始字节与独立暂存区快照），侧边栏实时点亮 **「退回改码前」**。
- **告别繁琐 Git 命令**：在侧边栏或全局面板即可完成智能分组提交、逐行 Diff 查看、逐块冲突解决、分支地铁图浏览与单文件历史还原。
- **人机协作的安全边界**：AI 可以自由读取仓库状态与历史，但涉及**提交、丢弃修改、回档、删除分支、强推**等高危或变更操作时，必须先生成待确认方案，由你在面板中亲手确认后执行。

---

## 🎯 核心功能

### 1. 三视图可视化工作台（MCP App）
支持在 Antigravity **右侧边栏** 或 **左侧全局导航** 中打开：

- **工作区（Workspace）**
  - **智能存档面板**：支持 **AI 智能存档**（自动按语义分组生成多个提交方案）、**快速存档**，以及**自然语言 / Git 命令**双模式指令栏。
  - **变更与冲突处理**：清晰展示变更文件树、逐行 Diff 预览，以及可视化**逐块冲突解决**。
- **时光机（Time Machine）**
  - **多分支提交 DAG 地铁图**：直观查看分支演进与提交拓扑。
  - **历史操作**：支持单文件历史还原、任意版本对比（Compare）、撤回 / 并入最近存档、打标签（Tag）等。
- **保险箱（Vault）**
  - **草稿箱（Stash）**：支持预览、放回工作区或保留备份。
  - **安全恢复点**：集中管理所有自动与手动恢复点，支持一键还原到改码前的完整状态。

### 2. AI 改码前自动保护点（Lifecycle Hooks）
- 通过 `hooks.json` 与 `hooks/agent-guard.mjs` 接入 Antigravity `PreInvocation` / `PreToolUse` / `Stop` 生命周期钩子。
- 在每轮 AI 首次执行写入类操作前，自动创建 `refs/git-save-point/recoveries/<id>` 恢复点，并将状态跨进程同步至 `${PLUGIN_DATA}/turns-state.json`，实时联动 UI 按钮。

### 3. AI 工具与安全边界（MCP Server + Rules）
- **只读与安全操作直接调用**：`snapshot`、`diff`、`log`、`graph`、`checkpoint` 等操作无副作用，AI 可随时读取上下文。
- **变更与高危操作严格确认**：`propose_commits`（分组存档）、`propose_conflict_resolution`（冲突建议）、`propose_action`（丢弃、回档、删分支、强推等）仅将方案入队，**必须由用户在面板点击确认后才会执行**。

---

## 🚀 快速开始

### 环境要求
- **Node.js ≥ 22**
- 本机已安装并配置好 **`git`**
- **Antigravity (AGY)**

### 安装与部署

#### 🤖 方式一：AI 辅助安装（推荐）

如果你正在使用 **Antigravity**，可以直接把下面这段提示词发给 AI，让它自动完成环境检查、克隆、构建与本地插件部署：

```text
请帮我安装并部署 AGY-Git-Save-Point 插件（agy-git-save-point）：
1. 检查本机环境是否满足 Node.js >= 22 和 git 可用；
2. 将当前仓库（或替换为你的 GitHub 仓库地址）克隆到本地合适目录，若已在仓库目录内则直接进入；
3. 运行 `npm install` 安装依赖，并执行 `npm run deploy` 构建且部署到 `~/.gemini/config/plugins/agy-git-save-point`；
4. 运行 `npm test` 验证安装是否正常，最后告诉我如何在 Antigravity 中启用并打开面板。
```

#### 💻 方式二：手动安装

```bash
# 1. 克隆仓库并安装依赖
npm install

# 2. 构建并部署到本机 Antigravity 全局插件目录 (~/.gemini/config/plugins/agy-git-save-point)
npm run deploy
```

部署完成后，在 Antigravity 中启用 `agy-git-save-point` 插件，即可通过右侧边栏 `+` 菜单或左侧全局导航打开 **Git Save Point** 面板。

---

## 🛠️ 开发与测试

```bash
# 仅构建前端单文件产物 (dist/app.html) 与 MCP Server (dist/mcp-server.mjs)
npm run build

# 运行 AGY 适配层与集成测试（MCP Server / UI 适配 / Hooks 跨进程同步 / Stdio 产物）
npm test

# 运行核心 Git 引擎单元测试 (lib/*.cjs) + AGY 集成测试
npm run test:all
```

> **开发热重载提示**：启动 MCP Server 时设置环境变量 `GSP_APP_HTML` 指向 `dist/app.html`，修改前端后只需重新运行 `npm run build` 并重新打开侧边栏即可生效。

<details>
<summary>📁 目录结构（点击展开）</summary>

```text
agy-git-save-point/
├── plugin.json           # AGY 插件清单
├── mcp_config.json       # MCP Server 配置 (agy-git-save-point_gsp)
├── hooks.json            # 生命周期钩子配置
├── rules/AGENTS.md       # 常驻规则提示（约束 AI 安全边界）
├── assets/logo.svg       # 插件图标
├── lib/                  # 复用的 23 个核心 Git 引擎模块
├── src/
│   ├── core-host.mjs     # 宿主无关核心业务层
│   ├── turn-store.cjs    # 跨进程轮次保护状态存储
│   ├── mcp-server.mjs    # MCP Server（tools + ui:// 资源）
│   ├── ui/               # MCP App 前端适配与主题映射
│   ├── build.mjs         # esbuild 单文件打包脚本
│   └── deploy-local.mjs  # 部署到 ~/.gemini/config/plugins/agy-git-save-point
├── hooks/
│   └── agent-guard.mjs   # AGY Hook 执行脚本（fail-open）
└── dist/
    ├── app.html          # 自包含单文件 MCP App HTML
    └── mcp-server.mjs    # 打包后的独立 MCP Server
```

</details>

<details>
<summary>🔄 与原 DSH 版本的差异说明（点击展开）</summary>

1. **聊天输入框上方常驻提醒条（`composer.dock`）**：Antigravity 目前不提供输入框上方自定义悬浮条扩展点，已移除该组件；请通过右侧边栏 `+` 菜单或左侧全局导航打开 **Git Save Point** 面板。
2. **数据刷新机制**：将原长轮询替换为 3.5 秒轻量版本号轮询（`versionCheck`）+ 写操作后立即刷新，以适配 MCP App 的并发限制。
3. **偏好持久化**：隔离 iframe 中 `localStorage` 不可靠，「自然语言 / Git 命令」模式偏好已改为持久化到仓库 `.git/git-save-point-config.json`。
4. **本地插件目录**：Windows 下 Antigravity 插件扫描器不识别目录联接（Junction），因此 `npm run deploy` 会将精简后的运行时文件（不含 `node_modules`）直接同步到 `~/.gemini/config/plugins/agy-git-save-point`。

</details>
