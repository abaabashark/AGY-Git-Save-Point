'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { loadRecoveries } = require('../lib/intent.cjs')
const { resolveCommit } = require('../lib/write-guard.cjs')

const TTL_MS = 24 * 60 * 60 * 1000
const STALE_LOCK_MS = 10 * 1000
const MAX_TURNS = 64

function repoKeyOf(cwd) {
  if (!cwd || typeof cwd !== 'string') return ''
  const resolved = path.resolve(cwd)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function emptyState() {
  return {
    version: 1,
    turns: {},
    lastWriterByRepo: {},
    workspace: {
      selectedRepo: '',
      lastWorkspace: '',
      workspacePaths: [],
      recentRepos: [],
    },
  }
}

function sleepSync(ms) {
  try {
    const arr = new Int32Array(new SharedArrayBuffer(4))
    Atomics.wait(arr, 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) { /* fallback spin */ }
  }
}

function createTurnStore({ dataDir } = {}) {
  const baseDir = dataDir ? path.resolve(dataDir) : null
  const stateFile = baseDir ? path.join(baseDir, 'turns-state.json') : null
  const lockFile = stateFile ? `${stateFile}.lock` : null
  let memoryState = emptyState()

  function readRaw() {
    if (!stateFile) return memoryState
    try {
      const raw = fs.readFileSync(stateFile, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && parsed.turns && parsed.lastWriterByRepo) {
        if (!parsed.workspace || typeof parsed.workspace !== 'object') {
          parsed.workspace = { selectedRepo: '', lastWorkspace: '', workspacePaths: [], recentRepos: [] }
        }
        return parsed
      }
    } catch {
      /* missing or corrupt -> reset */
    }
    return emptyState()
  }

  function prune(data) {
    const now = Date.now()
    const entries = Object.entries(data.turns || {})
    for (const [id, turn] of entries) {
      const ts = Number(turn?.updatedAt || turn?.started || 0)
      if (ts && now - ts > TTL_MS * 2) {
        delete data.turns[id]
      }
    }
    const remaining = Object.entries(data.turns || {})
    if (remaining.length > MAX_TURNS) {
      remaining
        .sort((a, b) => Number(a[1]?.updatedAt || 0) - Number(b[1]?.updatedAt || 0))
        .slice(0, remaining.length - MAX_TURNS)
        .forEach(([id]) => { delete data.turns[id] })
    }
    for (const [rk, writer] of Object.entries(data.lastWriterByRepo || {})) {
      if (!writer || !data.turns[writer.conversationId]) {
        delete data.lastWriterByRepo[rk]
      }
    }
  }

  function mutate(fn) {
    if (!stateFile) {
      const result = fn(memoryState)
      prune(memoryState)
      return result
    }
    fs.mkdirSync(baseDir, { recursive: true })
    let acquired = false
    for (let attempt = 0; attempt < 25; attempt++) {
      try {
        const fd = fs.openSync(lockFile, 'wx')
        fs.closeSync(fd)
        acquired = true
        break
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          try {
            const st = fs.statSync(lockFile)
            if (Date.now() - st.mtimeMs > STALE_LOCK_MS) {
              fs.rmSync(lockFile, { force: true })
              continue
            }
          } catch { /* disappeared */ }
          sleepSync(15)
          continue
        }
        throw err
      }
    }
    if (!acquired) {
      // Fail open on extreme lock contention rather than blocking agent.
      const data = readRaw()
      return fn(data)
    }
    try {
      const data = readRaw()
      const result = fn(data)
      prune(data)
      const tmp = `${stateFile}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
      fs.renameSync(tmp, stateFile)
      return result
    } finally {
      try { fs.rmSync(lockFile, { force: true }) } catch { /* best effort */ }
    }
  }

  function onTurnStart({ conversationId, cwd } = {}) {
    const id = String(conversationId || '')
    if (!id) return null
    return mutate(data => {
      const prev = data.turns[id]
      const nextSeq = Number(prev?.turnSeq || 0) + 1
      data.turns[id] = {
        conversationId: id,
        turnSeq: nextSeq,
        cwd: cwd ? path.resolve(cwd) : (prev?.cwd || ''),
        repoKey: cwd ? repoKeyOf(cwd) : (prev?.repoKey || ''),
        stopped: false,
        explicit: false,
        uncertain: false,
        status: 'idle',
        reason: null,
        point: null,
        started: 0,
        sawChanges: false,
        consumed: false,
        updatedAt: Date.now(),
      }
      return data.turns[id]
    })
  }

  function onTurnStop({ conversationId } = {}) {
    const id = String(conversationId || '')
    if (!id) return null
    return mutate(data => {
      const turn = data.turns[id]
      if (!turn) return null
      turn.stopped = true
      turn.updatedAt = Date.now()
      return turn
    })
  }

  function claimBeforeWrite({ conversationId, cwd } = {}) {
    const id = String(conversationId || '')
    const rk = repoKeyOf(cwd)
    if (!rk) return { shouldCapture: false }
    return mutate(data => {
      let turn = data.turns[id]
      if (!turn || turn.stopped || turn.explicit || (turn.repoKey && turn.repoKey !== rk)) {
        const nextSeq = Number(turn?.turnSeq || 0) + 1
        turn = {
          conversationId: id,
          turnSeq: nextSeq,
          cwd: path.resolve(cwd),
          repoKey: rk,
          stopped: false,
          explicit: false,
          uncertain: false,
          status: 'idle',
          reason: null,
          point: null,
          started: 0,
          sawChanges: false,
          consumed: false,
          updatedAt: Date.now(),
        }
        data.turns[id] = turn
      }

      const prevWriter = data.lastWriterByRepo[rk]
      if (turn.status !== 'idle') {
        // Already captured or failed in this turn.
        if (prevWriter && (prevWriter.conversationId !== id || prevWriter.turnSeq !== turn.turnSeq)) {
          data.lastWriterByRepo[rk] = null
        }
        return { shouldCapture: false, turnSeq: turn.turnSeq, status: turn.status }
      }

      turn.cwd = path.resolve(cwd)
      turn.repoKey = rk
      turn.status = 'pending'
      turn.started = Date.now()
      turn.updatedAt = Date.now()
      data.lastWriterByRepo[rk] = {
        conversationId: id,
        turnSeq: turn.turnSeq,
        started: turn.started,
      }
      return { shouldCapture: true, turnSeq: turn.turnSeq }
    })
  }

  function recordCapture({ conversationId, cwd, turnSeq, status, point = null, reason = null } = {}) {
    const id = String(conversationId || '')
    const rk = repoKeyOf(cwd)
    return mutate(data => {
      const turn = data.turns[id]
      if (!turn || (turnSeq != null && turn.turnSeq !== turnSeq)) return null
      turn.status = status
      turn.point = point
      turn.reason = reason
      turn.updatedAt = Date.now()
      if (rk && data.lastWriterByRepo[rk]?.conversationId === id && data.lastWriterByRepo[rk]?.turnSeq === turn.turnSeq) {
        data.lastWriterByRepo[rk].status = status
      }
      return turn
    })
  }

  function explicit(entry, sessionId, point) {
    const id = String(sessionId || '')
    const rk = repoKeyOf(entry?.cwd)
    if (!rk) return
    mutate(data => {
      const current = data.turns[id]
      if (current && !current.stopped && !current.explicit && current.status === 'protected') return
      const nextSeq = Number(current?.turnSeq || 0) + 1
      data.turns[id] = {
        conversationId: id,
        turnSeq: nextSeq,
        cwd: path.resolve(entry.cwd),
        repoKey: rk,
        stopped: false,
        explicit: true,
        uncertain: false,
        status: 'protected',
        reason: null,
        point,
        started: Date.now(),
        sawChanges: false,
        consumed: false,
        updatedAt: Date.now(),
      }
      data.lastWriterByRepo[rk] = {
        conversationId: id,
        turnSeq: nextSeq,
        started: data.turns[id].started,
        status: 'protected',
      }
    })
  }

  function resolveTurnForState(data, rk, sessionId) {
    if (sessionId) {
      const turn = data.turns[sessionId]
      if (turn && turn.repoKey === rk) return { turn, id: sessionId }
    }
    const writer = data.lastWriterByRepo[rk]
    if (!writer || !writer.conversationId) return { turn: null, id: '' }
    const turn = data.turns[writer.conversationId]
    if (!turn || turn.repoKey !== rk || turn.turnSeq !== writer.turnSeq) return { turn: null, id: '' }
    return { turn, id: writer.conversationId }
  }

  async function state(entry, sessionId, snapshot) {
    const rk = repoKeyOf(entry?.cwd)
    if (!rk) return { latestAgentRecovery: null }
    const data = readRaw()
    const { turn, id } = resolveTurnForState(data, rk, String(sessionId || ''))
    if (!turn || turn.consumed || turn.status === 'idle') return { latestAgentRecovery: null }
    const unavailable = status => ({ latestAgentRecovery: null, agentProtection: { status, reason: turn.reason } })
    if (turn.status !== 'protected' || !turn.point) return unavailable(turn.status || 'pending')

    const point = turn.point
    const changed = Number(snapshot?.summary?.changed || 0)
    if (changed > 0 && !turn.sawChanges) {
      mutate(d => {
        if (d.turns[id] && d.turns[id].turnSeq === turn.turnSeq) {
          d.turns[id].sawChanges = true
          d.turns[id].updatedAt = Date.now()
        }
      })
      turn.sawChanges = true
    }
    if (changed === 0 && (turn.stopped || turn.sawChanges)) {
      mutate(d => {
        if (d.turns[id] && d.turns[id].turnSeq === turn.turnSeq) {
          d.turns[id].consumed = true
          d.turns[id].updatedAt = Date.now()
        }
      })
      return { latestAgentRecovery: null }
    }

    const writer = data.lastWriterByRepo[rk]
    const isLatestWriter = writer && writer.conversationId === id && writer.turnSeq === turn.turnSeq
    if (turn.uncertain || !isLatestWriter || !snapshot?.repo || snapshot.branch !== point.branch ||
        (snapshot.head?.hash ?? null) !== point.head || snapshot.summary?.conflicts ||
        !['attached', 'detached'].includes(snapshot.headState?.mode)) {
      return unavailable('uncertain')
    }

    try {
      const list = await loadRecoveries(entry.executor)
      const item = list.find(r => r.id === point.id)
      const age = Date.now() - Number(item?.createdAt)
      if (!Number.isFinite(age) || age < -300000 || age > TTL_MS ||
          item.commit !== point.commit || item.ref !== point.ref || item.indexTree !== point.indexTree ||
          item.head !== point.head || item.format !== point.format || item.rawTree !== point.rawTree ||
          item.tree !== point.tree || await resolveCommit(entry.executor, point.ref) !== point.commit) {
        return unavailable('uncertain')
      }
      return { latestAgentRecovery: item, agentProtection: { status: 'protected' } }
    } catch {
      return unavailable('uncertain')
    }
  }

  function restored(entry) {
    const rk = repoKeyOf(entry?.cwd)
    if (!rk) return
    mutate(data => {
      const writer = data.lastWriterByRepo[rk]
      if (writer && data.turns[writer.conversationId]) {
        data.turns[writer.conversationId].consumed = true
        data.turns[writer.conversationId].updatedAt = Date.now()
      }
      data.lastWriterByRepo[rk] = null
    })
  }

  function recordWorkspace({ cwd, workspacePaths } = {}) {
    const paths = []
    if (Array.isArray(workspacePaths)) {
      for (const p of workspacePaths) {
        if (typeof p === 'string' && p.trim()) paths.push(path.resolve(p.trim()))
      }
    }
    const primary = (typeof cwd === 'string' && cwd.trim()) ? path.resolve(cwd.trim()) : (paths[0] || '')
    if (!primary && paths.length === 0) return null
    return mutate(data => {
      data.workspace ||= { selectedRepo: '', lastWorkspace: '', workspacePaths: [], recentRepos: [] }
      if (primary) data.workspace.lastWorkspace = primary
      if (paths.length > 0) data.workspace.workspacePaths = [...new Set(paths)].slice(0, 10)
      return data.workspace
    })
  }

  function setSelectedRepo(dir) {
    const resolved = (typeof dir === 'string' && dir.trim()) ? path.resolve(dir.trim()) : ''
    return mutate(data => {
      data.workspace ||= { selectedRepo: '', lastWorkspace: '', workspacePaths: [], recentRepos: [] }
      data.workspace.selectedRepo = resolved
      if (resolved) {
        const key = repoKeyOf(resolved)
        const existing = Array.isArray(data.workspace.recentRepos) ? data.workspace.recentRepos : []
        data.workspace.recentRepos = [
          resolved,
          ...existing.filter(item => repoKeyOf(item) !== key),
        ].slice(0, 10)
      }
      return data.workspace
    })
  }

  function getWorkspaceState() {
    const data = readRaw()
    const ws = data.workspace || {}
    return {
      selectedRepo: typeof ws.selectedRepo === 'string' ? ws.selectedRepo : '',
      lastWorkspace: typeof ws.lastWorkspace === 'string' ? ws.lastWorkspace : '',
      workspacePaths: Array.isArray(ws.workspacePaths) ? ws.workspacePaths : [],
      recentRepos: Array.isArray(ws.recentRepos) ? ws.recentRepos : [],
    }
  }

  return {
    stateFile,
    onTurnStart,
    onTurnStop,
    claimBeforeWrite,
    recordCapture,
    explicit,
    state,
    restored,
    readRaw,
    recordWorkspace,
    setSelectedRepo,
    getWorkspaceState,
  }
}

module.exports = { createTurnStore, repoKeyOf }
