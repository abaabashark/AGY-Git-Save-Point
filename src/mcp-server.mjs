import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  RootsListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { createCoreHost } from './core-host.mjs'

const require = createRequire(import.meta.url)
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const turnStorePath = fs.existsSync(path.resolve(__dirname, 'turn-store.cjs'))
  ? path.resolve(__dirname, 'turn-store.cjs')
  : path.resolve(__dirname, '../src/turn-store.cjs')
const { createTurnStore } = require(turnStorePath)

export const APP_URI = 'ui://git-save-point/app.html'
const MAX_RESULT_BYTES = 920 * 1024

function parseArgs(argv) {
  const out = { dataDir: '', cwd: '', appHtml: '' }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--data-dir=')) out.dataDir = arg.slice('--data-dir='.length)
    else if (arg === '--data-dir' && argv[i + 1]) out.dataDir = argv[++i]
    else if (arg.startsWith('--cwd=')) out.cwd = arg.slice('--cwd='.length)
    else if (arg === '--cwd' && argv[i + 1]) out.cwd = argv[++i]
    else if (arg.startsWith('--app-html=')) out.appHtml = arg.slice('--app-html='.length)
    else if (arg === '--app-html' && argv[i + 1]) out.appHtml = argv[++i]
  }
  return out
}

function uriToPath(uri) {
  if (typeof uri !== 'string' || !uri) return null
  if (uri.startsWith('file://')) {
    try {
      return fileURLToPath(uri)
    } catch {
      return null
    }
  }
  return path.resolve(uri)
}

function resolveAppHtmlPath(explicit) {
  const candidates = [
    explicit,
    process.env.GSP_APP_HTML,
    path.resolve(__dirname, 'app.html'),
    path.resolve(__dirname, '../dist/app.html'),
  ].filter(Boolean)
  for (const file of candidates) {
    if (fs.existsSync(file)) return file
  }
  return candidates[candidates.length - 1]
}

function loadAppHtml(explicit) {
  const file = resolveAppHtmlPath(explicit)
  try {
    const html = fs.readFileSync(file, 'utf8')
    if (html && html.trim().length > 0) return html
  } catch {
    /* fallback below */
  }
  return `<!doctype html><html><body style="font-family:system-ui;padding:16px"><h3>Git Save Point UI bundle missing</h3><p>Expected <code>${file}</code>. Run <code>npm run build</code> in the plugin directory.</p></body></html>`
}

function capPayloadSize(result) {
  let json = JSON.stringify(result)
  if (Buffer.byteLength(json, 'utf8') <= MAX_RESULT_BYTES) {
    return { result, json }
  }
  const trimmed = { ...result, _truncatedForMcp: true }
  if (trimmed.diff && typeof trimmed.diff.text === 'string' && trimmed.diff.text.length > 64 * 1024) {
    trimmed.diff = { ...trimmed.diff, text: trimmed.diff.text.slice(0, 64 * 1024) + '\n…（超出 MCP 传输上限已截断）', truncated: true }
  }
  if (trimmed.detail && typeof trimmed.detail.text === 'string' && trimmed.detail.text.length > 64 * 1024) {
    trimmed.detail = { ...trimmed.detail, text: trimmed.detail.text.slice(0, 64 * 1024) + '\n…（超出 MCP 传输上限已截断）', truncated: true }
  }
  if (typeof trimmed.text === 'string' && trimmed.text.length > 64 * 1024) {
    trimmed.text = trimmed.text.slice(0, 64 * 1024) + '\n…（超出 MCP 传输上限已截断）'
  }
  json = JSON.stringify(trimmed)
  if (Buffer.byteLength(json, 'utf8') <= MAX_RESULT_BYTES) {
    return { result: trimmed, json }
  }
  const minimal = {
    ok: false,
    error: 'payload-too-large',
    message: '返回内容超过 MCP 单次传输上限（1 MiB），请缩小查看范围或改用单文件查看。',
  }
  return { result: minimal, json: JSON.stringify(minimal) }
}

function isInsideDir(parent, child) {
  if (!parent || !child) return false
  const p = path.resolve(parent).toLowerCase()
  const c = path.resolve(child).toLowerCase()
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
}

function existingDir(dir) {
  if (!dir || typeof dir !== 'string') return ''
  try {
    const resolved = path.resolve(dir)
    return fs.statSync(resolved).isDirectory() ? resolved : ''
  } catch {
    return ''
  }
}

export function createGspMcpServer(options = {}) {
  const dataDir = options.dataDir || process.env.PLUGIN_DATA || ''
  const turnStore = options.turnStore || createTurnStore({ dataDir })
  const pluginRoot = process.env.PLUGIN_ROOT ? path.resolve(process.env.PLUGIN_ROOT) : path.resolve(__dirname, '..')

  function pickInitialCwd() {
    if (options.cwd) return path.resolve(options.cwd)
    const ws = turnStore.getWorkspaceState?.() || {}
    const fromState = existingDir(ws.selectedRepo) || existingDir(ws.lastWorkspace) || existingDir(ws.workspacePaths?.[0])
    if (fromState && !isInsideDir(pluginRoot, fromState)) return fromState
    const procCwd = process.cwd()
    if (!isInsideDir(pluginRoot, procCwd)) return procCwd
    return os.homedir()
  }

  const defaultCwd = pickInitialCwd()
  const core = createCoreHost({
    defaultRoot: defaultCwd,
    turnStore,
    aiAvailable: true,
    enableWatch: options.enableWatch !== false,
  })

  const server = new Server(
    { name: 'agy-git-save-point', version: '0.1.0' },
    { capabilities: { tools: {}, resources: {} } },
  )

  async function syncRootsFromHost() {
    try {
      const caps = server.getClientCapabilities?.()
      if (!caps?.roots) return
      const resp = await server.listRoots()
      const paths = (resp?.roots || [])
        .map(r => uriToPath(r?.uri))
        .filter(p => p && fs.existsSync(p))
      if (paths.length > 0) {
        core.setAllowedRoots(paths)
      }
    } catch {
      /* client may not support roots/list */
    }
  }

  server.oninitialized = () => {
    void syncRootsFromHost()
  }

  server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
    await syncRootsFromHost()
  })

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: APP_URI,
        name: 'Git Save Point Workbench',
        description: 'Visual Git Save Point three-tab workbench (Workspace, Time Machine, Vault).',
        mimeType: 'text/html;profile=mcp-app',
        _meta: {
          ui: { prefersBorder: false },
        },
      },
    ],
  }))

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    if (req.params?.uri !== APP_URI) {
      throw new Error(`Unknown resource: ${req.params?.uri}`)
    }
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: loadAppHtml(options.appHtml),
          _meta: {
            ui: { prefersBorder: false },
          },
        },
      ],
    }
  })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'open_git_save_point',
        title: 'Git Save Point',
        description:
          'Open the interactive Git Save Point visual workbench (Workspace, Time Machine commit graph, Stash & Recovery Vault) in the side pane or global view.',
        inputSchema: {
          type: 'object',
          properties: {
            cwd: {
              type: 'string',
              description: 'Optional workspace or repository directory path to focus.',
            },
          },
          additionalProperties: false,
        },
        _meta: {
          ui: { resourceUri: APP_URI },
          'com.google.antigravity/ui': {
            entrypoints: [
              { type: 'aux_pane', title: 'Git Save Point' },
              { type: 'global', title: 'Git Save Point' },
            ],
          },
        },
      },
      {
        name: core.toolDefinition.name,
        title: 'Git Save Point Agent Tool',
        description: core.toolDefinition.description,
        inputSchema: core.toolDefinition.parameters,
      },
      {
        name: 'gsp_api',
        title: 'Git Save Point Internal RPC',
        description: 'App-only RPC endpoint used by the Git Save Point UI.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', description: 'Action name for core host handleApi.' },
            sessionId: { type: 'string', description: 'Logical UI session identifier.' },
            payload: { type: 'object', additionalProperties: true, description: 'Action payload.' },
          },
          required: ['action'],
          additionalProperties: true,
        },
        _meta: {
          ui: { visibility: ['app'] },
        },
      },
    ],
  }))

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params?.name
    const args = (req.params?.arguments && typeof req.params.arguments === 'object') ? req.params.arguments : {}

    if (name === 'open_git_save_point') {
      if (typeof args.cwd === 'string' && args.cwd.trim()) {
        const target = path.resolve(args.cwd.trim())
        if (existingDir(target)) {
          core.setDefaultRoot(target)
          turnStore.setSelectedRepo?.(target)
        }
      } else {
        await syncRootsFromHost()
      }
      const snap = await core.handleApi({ action: 'snapshot', sessionId: 'default' })
      const cwd = snap?.cwd || core.getDefaultRoot()
      const summary = snap?.ok && snap.snapshot?.repo
        ? `Git Save Point 已打开：${cwd}（分支 ${snap.snapshot.branch || 'HEAD'}，待处理变更 ${snap.snapshot.summary?.changed || 0} 项）。`
        : `Git Save Point 已打开：${cwd}（当前目录未初始化 Git 仓库或可在面板中选择子目录）。`
      const structured = { ok: true, cwd, opened: true }
      return {
        content: [{ type: 'text', text: summary }],
        structuredContent: structured,
      }
    }

    if (name === 'gsp_api') {
      const { payload, ...top } = args
      const merged = (payload && typeof payload === 'object' && !Array.isArray(payload))
        ? { ...payload, ...top }
        : top
      if (!merged.sessionId) merged.sessionId = 'default'
      let rawResult
      try {
        rawResult = await core.handleApi(merged)
      } catch (err) {
        rawResult = {
          ok: false,
          error: {
            code: 'git-save-point/failed',
            message: err instanceof Error ? err.message : String(err),
          },
        }
      }
      const { result, json } = capPayloadSize(rawResult)
      return {
        content: [{ type: 'text', text: json }],
        structuredContent: result,
      }
    }

    if (name === core.toolDefinition.name) {
      let rawResult
      try {
        rawResult = await core.toolDefinition.execute(args, { sessionId: 'default' })
      } catch (err) {
        rawResult = {
          ok: false,
          error: 'tool-failed',
          message: err instanceof Error ? err.message : String(err),
        }
      }
      const { result, json } = capPayloadSize(rawResult)
      return {
        content: [{ type: 'text', text: json }],
        structuredContent: result,
      }
    }

    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool: ${name}` }],
    }
  })

  return { server, core, turnStore, syncRootsFromHost }
}

async function main() {
  const cli = parseArgs(process.argv.slice(2))
  const { server, core } = createGspMcpServer({
    dataDir: cli.dataDir || process.env.PLUGIN_DATA || '',
    cwd: cli.cwd || '',
    appHtml: cli.appHtml || '',
  })
  const transport = new StdioServerTransport()
  await server.connect(transport)

  const shutdown = () => {
    try { core.dispose() } catch { /* best effort */ }
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  process.stdin.on('end', shutdown)
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)
if (isEntry) {
  main().catch(err => {
    process.stderr.write(`[agy-git-save-point] fatal: ${err instanceof Error ? err.stack || err.message : String(err)}\n`)
    process.exit(1)
  })
}
