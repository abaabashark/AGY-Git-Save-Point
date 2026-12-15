import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

function readStdin() {
  return new Promise(resolve => {
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => { data += chunk })
    process.stdin.on('end', () => resolve(data))
    process.stdin.on('error', () => resolve(data))
  })
}

function resolveDataDir() {
  return process.env.PLUGIN_DATA || process.env.GSP_DATA_DIR || path.join(os.tmpdir(), 'agy-git-save-point-data')
}

function findGitRoot(startDir) {
  if (!startDir || typeof startDir !== 'string') return null
  let cur = path.resolve(startDir)
  for (let i = 0; i < 20; i++) {
    try {
      if (fs.existsSync(path.join(cur, '.git'))) return cur
    } catch {
      return null
    }
    const parent = path.dirname(cur)
    if (!parent || parent === cur) break
    cur = parent
  }
  return null
}

function readAutoCheckpointEnabled(gitDir) {
  if (!gitDir) return true
  try {
    const { metadataPath } = require('../lib/storage-names.cjs')
    const file = metadataPath(gitDir, 'config', true)
    if (!fs.existsSync(file)) return true
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed.autoCheckpointBeforeAgent === 'boolean') {
      return parsed.autoCheckpointBeforeAgent
    }
  } catch {
    /* default enabled */
  }
  return true
}

function outputJson(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

async function handleHook(payload) {
  const event = String(payload?.hookEventName || '')
  const conversationId = String(payload?.conversationId || '')
  const rawCwd = payload?.cwd || (Array.isArray(payload?.workspacePaths) ? payload.workspacePaths[0] : '') || ''
  const dataDir = resolveDataDir()

  if (event === 'PreInvocation') {
    const { createTurnStore } = require('../src/turn-store.cjs')
    const store = createTurnStore({ dataDir })
    const repoRoot = findGitRoot(rawCwd)
    if (rawCwd || (Array.isArray(payload?.workspacePaths) && payload.workspacePaths.length)) {
      store.recordWorkspace({ cwd: repoRoot || rawCwd, workspacePaths: payload?.workspacePaths })
    }
    // Only mark new turn boundary at invocationNum === 0
    if (Number(payload?.invocationNum) === 0 && conversationId) {
      store.onTurnStart({ conversationId, cwd: repoRoot || rawCwd })
    }
    return {}
  }

  if (event === 'Stop') {
    if (conversationId) {
      const { createTurnStore } = require('../src/turn-store.cjs')
      const store = createTurnStore({ dataDir })
      store.onTurnStop({ conversationId })
    }
    return { decision: 'allow' }
  }

  if (event === 'PreToolUse') {
    const repoRoot = findGitRoot(rawCwd)
    const { createTurnStore } = require('../src/turn-store.cjs')
    const store = createTurnStore({ dataDir })
    if (rawCwd || (Array.isArray(payload?.workspacePaths) && payload.workspacePaths.length)) {
      store.recordWorkspace({ cwd: repoRoot || rawCwd, workspacePaths: payload?.workspacePaths })
    }
    if (!repoRoot || !conversationId) {
      return { decision: 'allow' }
    }
    const claim = store.claimBeforeWrite({ conversationId, cwd: repoRoot })
    if (!claim.shouldCapture) {
      return { decision: 'allow' }
    }

    const { createGitExecutor } = require('../lib/git-exec.cjs')
    const { gitDirPath } = require('../lib/storage-names.cjs')
    const { makeRecovery } = require('../lib/intent.cjs')

    const parent = path.dirname(repoRoot)
    const ceilingEnv = parent && parent !== repoRoot ? { GIT_CEILING_DIRECTORIES: parent } : undefined
    const executor = createGitExecutor({ cwd: repoRoot, env: ceilingEnv })

    try {
      const gitDir = await gitDirPath(executor)
      if (!readAutoCheckpointEnabled(gitDir)) {
        store.recordCapture({
          conversationId,
          cwd: repoRoot,
          turnSeq: claim.turnSeq,
          status: 'disabled',
        })
        return { decision: 'allow' }
      }
      const result = await makeRecovery(executor, {
        label: 'AI 改码前自动保护点',
        source: 'agent',
        keepClean: true,
      })
      if (!result.recovery) {
        store.recordCapture({
          conversationId,
          cwd: repoRoot,
          turnSeq: claim.turnSeq,
          status: 'failed',
          reason: result.reason || 'checkpoint-failed',
        })
      } else {
        store.recordCapture({
          conversationId,
          cwd: repoRoot,
          turnSeq: claim.turnSeq,
          status: 'protected',
          point: result.recovery,
        })
      }
    } catch (err) {
      store.recordCapture({
        conversationId,
        cwd: repoRoot,
        turnSeq: claim.turnSeq,
        status: 'failed',
        reason: err instanceof Error ? err.message : String(err),
      })
    }
    return { decision: 'allow' }
  }

  return {}
}

async function main() {
  const raw = await readStdin()
  let payload = {}
  try {
    payload = raw.trim() ? JSON.parse(raw) : {}
  } catch {
    payload = {}
  }
  try {
    const out = await handleHook(payload)
    outputJson(out)
  } catch {
    // Always fail open so hook never blocks agent execution
    const event = String(payload?.hookEventName || '')
    outputJson(event === 'PreToolUse' || event === 'Stop' ? { decision: 'allow' } : {})
  }
}

main()
