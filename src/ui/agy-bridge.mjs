import React from 'react'
import { createRoot } from 'react-dom/client'
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps'
import { createGitSavePointClient } from './client-panel.js'

const SESSION_ID = 'default'

function parseToolResult(result) {
  if (!result) return { ok: false, message: '空响应' }
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent
  }
  const textBlock = Array.isArray(result.content)
    ? result.content.find(c => c && c.type === 'text' && typeof c.text === 'string')
    : null
  if (textBlock) {
    try {
      return JSON.parse(textBlock.text)
    } catch {
      return { ok: !result.isError, message: textBlock.text }
    }
  }
  return { ok: !result.isError, message: result.isError ? 'MCP 工具调用失败' : '' }
}

async function boot() {
  const app = new App({ name: 'Git Save Point', version: '0.1.0' }, {})

  let currentLocale = 'zh'
  let clientApi = null
  let setLocaleState = null
  let bumpHostState = null

  function hasMessageCapability() {
    const caps = app.getHostCapabilities?.() || {}
    return Boolean(caps.message)
  }

  function applyHostContext(ctx) {
    if (!ctx) return
    if (ctx.theme) {
      applyDocumentTheme(ctx.theme)
      document.documentElement.setAttribute('data-theme', ctx.theme)
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables)
    }
    if (ctx.locale) {
      const next = String(ctx.locale).toLowerCase().startsWith('en') ? 'en' : 'zh'
      if (next !== currentLocale) {
        currentLocale = next
        if (setLocaleState) setLocaleState(next)
      }
    }
    if (bumpHostState) bumpHostState(v => v + 1)
  }

  async function callApi(sessionId, action, payload = {}) {
    try {
      const raw = await app.callServerTool({
        name: 'gsp_api',
        arguments: {
          action,
          sessionId: sessionId || SESSION_ID,
          payload,
        },
      })
      return parseToolResult(raw)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { ok: false, message, error: { code: 'mcp-call-failed', message } }
    }
  }

  const sessionProxy = {
    async prompt(blocks) {
      const text = (Array.isArray(blocks) ? blocks : [])
        .map(b => (typeof b === 'string' ? b : (b && typeof b.text === 'string' ? b.text : '')))
        .filter(Boolean)
        .join('\n')
      if (!text) return { ok: false }
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
      })
      return { ok: true, value: { accepted: true } }
    },
  }

  function getSession() {
    return hasMessageCapability() ? sessionProxy : null
  }

  // Register handlers BEFORE connect() per MCP Apps spec
  app.onhostcontextchanged = (ctx) => {
    applyHostContext(ctx)
  }
  app.ontoolinput = () => {}
  app.ontoolresult = () => {
    if (bumpHostState) bumpHostState(v => v + 1)
    if (clientApi) {
      void clientApi.refreshSnapshot(SESSION_ID, 'toolresult')
    }
  }

  try {
    await app.connect()
    applyHostContext(app.getHostContext?.())
  } catch (err) {
    // Allow standalone browser preview debugging if opened outside MCP host
    console.warn('[agy-git-save-point] app.connect() warning:', err)
  }

  clientApi = createGitSavePointClient({
    React,
    callApi,
    getSession,
    onModeChange(mode) {
      void callApi(SESSION_ID, 'config', { uiMode: mode })
    },
  })

  // Sync persisted uiMode from backend config on startup
  try {
    const cfg = await callApi(SESSION_ID, 'config', {})
    if (cfg?.ok && (cfg.config?.uiMode === 'git' || cfg.config?.uiMode === 'plain')) {
      clientApi.__test.saveModePreference(cfg.config.uiMode)
    }
  } catch {
    /* ignore */
  }

  function RootApp() {
    const [locale, setLocale] = React.useState(currentLocale)
    const [hostTick, setHostTick] = React.useState(0)
    React.useEffect(() => {
      setLocaleState = setLocale
      bumpHostState = setHostTick
      return () => {
        setLocaleState = null
        bumpHostState = null
      }
    }, [])
    const t = React.useMemo(() => clientApi.createTranslator(locale), [locale])
    return React.createElement(clientApi.GitSavePointPanel, {
      gspSessionId: SESSION_ID,
      hostTick,
      t,
    })
  }

  const mountEl = document.getElementById('root')
  if (mountEl) {
    createRoot(mountEl).render(React.createElement(RootApp))
  }
}

boot().catch(err => {
  const el = document.getElementById('root')
  if (el) {
    el.textContent = 'Git Save Point failed to start: ' + (err instanceof Error ? err.message : String(err))
  }
})
