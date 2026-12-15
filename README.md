# agy-git-save-point

**Git Save Point for Antigravity (AGY)** —— 从 [dsh-git-save-point](https://github.com/abaabashark/Git-Save-Point) 完整移植的 Antigravity 可视化 Git 助手插件（MCP Server + MCP App + Lifecycle Hooks + Rules）。

## 核心功能

- **右侧边栏 / 左侧全局三视图工作台**（MCP App）：
  - **工作区**：智能存档面板（AI 智能存档、快速存档、自然语言指令栏）、变更文件树、逐行 Diff 与逐块冲突解决。
  - **时光机**：多分支提交 DAG 地铁图、单文件历史还原、版本对比、撤回/并入最近存档、打标签。
  - **保险箱**：草稿箱（Stash）预览/放回/保留备份、安全恢复点（磁盘原始字节 + 独立暂存区快照）。
- **AI 工具与安全边界**（`git_save_point` MCP 工具 + `rules/AGENTS.md`）：
  - 只读与安全操作（`snapshot`、`diff`、`log`、`graph`、`checkpoint` 等）可直接调用。
  - 分组存档 / 冲突建议 / 高危操作（`propose_commits`、`propose_conflict_resolution`、`propose_action`、`discard`、`rollback`、`delete_branch`、`force_push` 等）仅入队待确认方案，必须由用户在面板确认执行。
- **AI 改码前自动保护点**（`hooks.json` + `hooks/agent-guard.mjs`）：
  - 通过 `PreInvocation` / `PreToolUse` / `Stop` 生命周期钩子，在每轮 AI 首次调用写入类工具前自动拍下 `refs/git-save-point/recoveries/<id>` 恢复点。
  - 跨进程状态同步至 `${PLUGIN_DATA}/turns-state.json`，在侧边栏实时点亮 **「退回改码前」**。

## 目录结构

```text
E:\agy-git-save-point\
├── plugin.json           # AGY 插件清单
├── mcp_config.json       # MCP Server 配置 (agy-git-save-point_gsp)
├── hooks.json            # 生命周期钩子配置
├── rules/AGENTS.md       # 常驻规则提示
├── assets/logo.svg       # 插件图标
├── lib/                  # 原封不动复用的 23 个核心 Git 引擎模块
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

## 构建、部署与测试

需要 **Node.js ≥ 22** 与本机可用的 `git`。

```bash
# 安装开发/构建依赖
npm install

# 构建 dist/app.html 与 dist/mcp-server.mjs
npm run build

# 构建并部署到本机 Antigravity 全局插件目录 (~/.gemini/config/plugins/agy-git-save-point)
npm run deploy

# 运行 AGY 适配层与集成测试（MCP Server / UI 适配 / Hooks 跨进程同步 / Stdio 产物）
npm test

# 运行核心 lib/*.cjs 单元测试 + AGY 集成测试
npm run test:all
```

> **开发热重载提示**：可在启动 MCP Server 时设置环境变量 `GSP_APP_HTML` 指向 `dist/app.html`，修改前端后只需重新 `npm run build` 并重新打开侧边栏即可生效。

## 与原 DSH 版本的差异说明

1. **聊天输入框上方常驻提醒条（`composer.dock`）**：Antigravity 目前不提供输入框上方自定义悬浮条扩展点，已移除该组件；请通过右侧边栏 `+` 菜单或左侧全局导航打开 **Git Save Point** 面板。
2. **数据刷新机制**：将原长轮询替换为 3.5 秒轻量版本号轮询（`versionCheck`）+ 写操作后立即刷新，以适配 MCP App 的并发限制。
3. **偏好持久化**：隔离 iframe 中 `localStorage` 不可靠，「自然语言 / Git 命令」模式偏好已改为持久化到仓库 `.git/git-save-point-config.json`。
4. **本地插件目录**：Windows 下 Antigravity 插件扫描器不识别目录联接（Junction），因此 `npm run deploy` 会将精简后的运行时文件（不含 `node_modules`）直接同步到 `~/.gemini/config/plugins/agy-git-save-point`。
