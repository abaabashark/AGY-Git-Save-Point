'use strict'
// dsh-git-save-point host plugin (DeepSeek Harness).
//
// Phase 3 — deeper host integration:
//   · change hubs (lib/hub.cjs) + fs watching + agent events replace the old
//     8-second dead polling; clients long-poll `waitChange` instead;
//   · auto checkpoints before an agent writes files (source: 'agent'), so a
//     bad AI round can be rolled back losslessly;
//   · conflict parsing/resolution routes (lib/conflict.cjs);
//   · a `git_save_point` agent tool that allows read-only / safe actions but can
//     never silently run destructive ones (user-only operations);
//   · `diagnose` pushes a ready-to-use prompt into the live session.
//
// Everything host-specific is optional: without ctx.on / ctx.tools the plugin
// still serves the HTTP API and every node:test mock keeps working.

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createGitExecutor } = require('../lib/git-exec.cjs')
const { createRepository, inProgressMode } = require('../lib/repository.cjs')
const { createGitSavePointService } = require('../lib/service.cjs')
const { createVersionHub } = require('../lib/hub.cjs')
const { gitDirPath, metadataPath } = require('../lib/storage-names.cjs')
const GINTENT = require('../lib/intent.cjs')
const { createAgentProtection, sessionIds } = require('../lib/agent-protection.cjs')
const GMSG = require('../lib/commit-message.cjs')
const GCONFLICT = require('../lib/conflict.cjs')
const guard = require('../lib/write-guard.cjs')
const GPROPOSALS = require('../lib/proposals.cjs')
const { previewGroups, commitGroup } = require('../lib/commit-group.cjs')
const { branchOf } = require('../lib/commit-ref.cjs')
const savePlan = require('../lib/save-plan.cjs')
const GSTYLE = require('../lib/commit-style.cjs')

export const name = 'agy-git-save-point'

// Destructive actions an agent may *plan* but must never *run* silently.
const DESTRUCTIVE_ACTIONS = new Set([
  'discard', 'revert', 'restore', 'rollback', 'resetHard', 'clean',
  'delete_branch', 'branchDelete', 'force_push', 'push_force', 'stashDrop',
])
const SAFE_TOOL_ACTIONS = new Set([
  'snapshot', 'log', 'diff', 'branches', 'history', 'checkpoint', 'create_branch',
  'suggest_message', 'status', 'stashList', 'conflicts', 'recoveries',
])

const FALLBACK_POLL_MS = 8000
// 每个仓库的每个会话最多保留 10 条提议。
const PROPOSAL_LIMIT = 10
const REQUEST_TTL_MS = 30 * 60 * 1000
const PROPOSAL_ACTION = { smartSave: 'propose_commits', reviewChanges: 'propose_commits', smartConflict: 'propose_conflict_resolution', nlOrchestrate: 'propose_action' }
// 微调任务的期望动作取决于被微调的卡类型；保存为提交卡、冲突为冲突卡。
function expectedProposalAction(request) {
  if (!request) return ''
  if (request.kind === 'refineProposal') {
    return request.proposalType === 'conflict' ? 'propose_conflict_resolution' : 'propose_commits'
  }
  return PROPOSAL_ACTION[request.kind] || ''
}
const READ_TOOL_ACTIONS = new Set(['snapshot', 'log', 'diff', 'branches', 'conflicts', 'recoveries', 'stashList', 'graph', 'compare', 'suggest_message'])
// 暂存、切换引用不一定改写工作区。只放行最终索引、HEAD 和分支/草稿引用，
// 忽略对象库、临时索引、锁与本插件的恢复点。
const WATCH_IGNORE_RE = /(^|[\\/])\.git([\\/]|$)/
const WATCH_STATE_RE = /^\.git\/(?:index|HEAD|refs\/(?:heads\/.+|stash))$/

function messageOf(err) {
  if (err instanceof Error) return err.message
  return typeof err === 'string' ? err : JSON.stringify(err)
}

function within(root, target) {
  const r = path.resolve(root)
  const t = path.resolve(r, target)
  return t === r ? null : t.startsWith(r + path.sep) ? t : null
}

export function createCoreHost(options = {}) {
  const autoCheckpointDefault = options.autoCheckpointBeforeAgent !== false
  const enableWatch = options.enableWatch !== false
  let currentDefaultRoot = path.resolve(options.defaultRoot || process.cwd())
  let allowedRootsList = [currentDefaultRoot]

  /** 每个工作树独立管理服务、刷新通知和最近的 AI 写入。 */
  const entries = new Map()

  /** 用户手动选中的仓库目录（会话级）：sessionId -> 绝对路径 */
  const dirSelections = new Map()
  // Reserve IDs before reading Git so a slow preparation cannot replace a
  // newer retry. Different task kinds can run independently in the same chat.
  const agentRequests = new Map()

  /** 最近一次用户明确选择/初始化的仓库：Agent 工具没有会话信息时用它兜底。 */
  let lastSelectedDir = null

  function setDefaultRoot(dir) {
    if (typeof dir !== 'string' || !dir.trim()) return
    const resolved = path.resolve(dir.trim())
    currentDefaultRoot = resolved
    if (!allowedRootsList.some(r => samePath(r, resolved))) {
      allowedRootsList = [resolved, ...allowedRootsList]
    }
    bumpAll('root-changed')
  }

  function setAllowedRoots(dirs) {
    const valid = (Array.isArray(dirs) ? dirs : [])
      .filter(d => typeof d === 'string' && d.trim())
      .map(d => path.resolve(d.trim()))
    if (valid.length === 0) return
    allowedRootsList = valid
    currentDefaultRoot = valid[0]
    bumpAll('root-changed')
  }

  function getDefaultRoot() {
    return currentDefaultRoot
  }

  /** 默认工作区根（不是会话根）：lastSelectedDir 只允许落在这个边界内。 */
  function defaultRoot() {
    return currentDefaultRoot
  }

  /** 会话的“工作区根”，也就是允许下钻的边界（不含用户选择）。 */
  function allowedRoot(sessionId) {
    if (typeof options.getSessionRoot === 'function') {
      const r = options.getSessionRoot(sessionId)
      if (typeof r === 'string' && r.length > 0) return path.resolve(r)
    }
    return currentDefaultRoot
  }

  function samePath(a, b) {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  }

  function insidePath(root, target) {
    const r = path.resolve(root)
    const t = path.resolve(target)
    if (samePath(r, t)) return true
    const withSep = r.endsWith(path.sep) ? r : r + path.sep
    return t.toLowerCase().startsWith(withSep.toLowerCase())
  }

  function isRepoDir(dir) {
    try {
      fs.statSync(path.join(dir, '.git'))
      return true
    } catch {
      return false
    }
  }

  function isDir(dir) {
    if (!dir || typeof dir !== 'string') return false
    try {
      return fs.statSync(dir).isDirectory()
    } catch {
      return false
    }
  }

  function rootOf(sessionId) {
    const key = sessionId || ''
    const picked = dirSelections.get(key)
    if (picked) {
      if (isDir(picked)) return picked
      dirSelections.delete(key)
    }
    const ws = options.turnStore?.getWorkspaceState?.()
    if (ws?.selectedRepo && isDir(ws.selectedRepo)) return ws.selectedRepo
    return allowedRoot(sessionId)
  }

  function quickRepos() {
    const ws = options.turnStore?.getWorkspaceState?.() || {}
    const seen = new Set()
    const list = []
    const candidates = [
      ws.selectedRepo,
      ...(Array.isArray(allowedRootsList) ? allowedRootsList : []),
      ws.lastWorkspace,
      ...(Array.isArray(ws.workspacePaths) ? ws.workspacePaths : []),
      ...(Array.isArray(ws.recentRepos) ? ws.recentRepos : []),
    ]
    for (const raw of candidates) {
      if (!raw || typeof raw !== 'string') continue
      const resolved = path.resolve(raw)
      const k = entryKey(resolved)
      if (seen.has(k) || !isDir(resolved)) continue
      seen.add(k)
      list.push({
        name: path.basename(resolved) || resolved,
        path: resolved,
        isRepo: isRepoDir(resolved),
      })
    }
    return list.slice(0, 12)
  }

  function readConfig(dir) {
    if (!dir) return {}
    const file = metadataPath(dir, 'config', true)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return {}
    if (!stat.isFile()) throw new Error('仓库配置不是普通文件。')
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('仓库配置格式无效。')
    return raw
  }

  function writeConfig(dir, patch) {
    if (!dir) throw new Error('找不到 Git 管理目录。')
    const file = metadataPath(dir, 'config')
    const lock = file + '.lock'
    const fd = fs.openSync(lock, 'wx')
    try {
      try {
        const next = { ...readConfig(dir), ...patch }
        fs.writeFileSync(fd, JSON.stringify(next, null, 2), 'utf8')
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(lock, file)
    } catch (err) {
      fs.rmSync(lock, { force: true })
      throw err
    }
  }

  async function configFor(executor) {
    let saved = {}
    try {
      saved = readConfig(await gitDirPath(executor))
    } catch {
      // 配置损坏仍允许浏览仓库。写入时严格检查，绝不覆盖无法读取的配置。
    }
    const style = GSTYLE.normalizeCommitStyle(saved)
    return {
      autoCheckpointBeforeAgent:
        typeof saved.autoCheckpointBeforeAgent === 'boolean'
          ? saved.autoCheckpointBeforeAgent
          : autoCheckpointDefault,
      commitStyle: style.commitStyle,
      commitStyleCustom: style.commitStyleCustom,
      uiMode: saved.uiMode === 'git' ? 'git' : 'plain',
    }
  }

  function startWatching(entry, cwd) {
    if (process.env.GIT_SAVE_POINT_NO_WATCH === '1') return
    // Recursive fs.watch is supported on Windows and macOS. Linux falls back
    // to the low-frequency poll below; the agent events still give us speed.
    try {
      const watcher = fs.watch(cwd, { recursive: true, persistent: false }, (_event, filename) => {
        const rel = typeof filename === 'string' ? filename : ''
        if (rel && WATCH_IGNORE_RE.test(rel) && !WATCH_STATE_RE.test(rel.replace(/\\/g, '/'))) return
        entry.hub.touch('fs')
      })
      watcher.on?.('error', () => { /* 目录被删/权限变化：靠兜底轮询 */ })
      entry.stopWatch = () => {
        try { watcher.close() } catch { /* best effort */ }
      }
    } catch {
      entry.stopWatch = null
    }
    entry.pollTimer = setInterval(() => entry.hub.touch('poll'), FALLBACK_POLL_MS)
    entry.pollTimer.unref?.()
  }

  function entryKey(cwd) {
    const resolved = path.resolve(cwd)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }

  function entryFor(cwd) {
    const resolved = path.resolve(cwd)
    const key = entryKey(resolved)
    let entry = entries.get(key)
    if (entry) return entry
    // 防止 git 越过当前选定目录向上爬到上级目录的 .git（导致界面仍显示更高一级目录的文件）。
    const parent = path.dirname(resolved)
    const ceilingEnv = parent && parent !== resolved ? { GIT_CEILING_DIRECTORIES: parent } : undefined
    const executor = createGitExecutor({ cwd: resolved, env: ceilingEnv })
    const repository = createRepository({ executor })
    const service = createGitSavePointService({ executor, repository })
    const hub = createVersionHub({ debounceMs: 250 })
    entry = {
      cwd: resolved, service, executor, repository, hub,
      stopWatch: null, pollTimer: null, lastAgentWrite: null,
      proposalQueues: new Map(),
    }
    entries.set(key, entry)
    if (enableWatch) startWatching(entry, resolved)
    return entry
  }

  function queueFor(entry, sessionId) {
    let queue = entry.proposalQueues.get(sessionId)
    if (!queue) {
      queue = { items: [], hub: entry.hub, sessionId, cwd: entry.cwd, stageRetries: new Map(), conflictReads: new Map() }
      entry.proposalQueues.set(sessionId, queue)
    }
    return queue
  }

  function findProposal(queue, id) {
    return queue.items.find(proposal => proposal.id === id) || null
  }

  /** 入队前只在当前会话和仓库里查找可替换的同类提议。 */
  function addProposal(queue, proposal, replace) {
    if (typeof replace === 'function') {
      queue.items = queue.items.filter(old => !replace(old))
    }
    const full = { ...proposal, id: randomUUID(), cwd: queue.cwd, sessionId: queue.sessionId, createdAt: Date.now() }
    queue.items.push(full)
    if (queue.items.length > PROPOSAL_LIMIT) queue.items.shift()
    queue.hub.bump('proposal')
    return full
  }

  function removeProposal(queue, id) {
    const before = queue.items.length
    queue.items = queue.items.filter(proposal => proposal.id !== id)
    if (queue.items.length !== before) queue.hub.bump('proposal')
    return queue.items.length !== before
  }

  // 审阅依据只保存在宿主队列中，不能由 Agent 或客户端覆盖。
  const commitReviews = new WeakMap()

  function failureOf(group, result, fallback) {
    const err = result && result.error ? result.error : null
    return {
      message: group.message,
      paths: group.paths,
      error: err?.plain || (err ? messageOf(err) : fallback),
      raw: String(err?.raw || (result && result.stderr) || ''),
      needsConfig: err?.needsConfig || null,
    }
  }

  const protection = options.turnStore || createAgentProtection(id => entryFor(rootOf(id)), configFor)

  function touchAll(reason) {
    for (const entry of entries.values()) entry.hub.touch(reason)
  }

  function bumpAll(reason) {
    for (const entry of entries.values()) entry.hub.bump(reason)
  }

  function disposeEntries() {
    for (const entry of entries.values()) {
      try { entry.stopWatch?.() } catch { /* best effort */ }
      if (entry.pollTimer) clearInterval(entry.pollTimer)
      try { entry.service.dispose() } catch { /* best effort */ }
      try { entry.hub.dispose() } catch { /* best effort */ }
    }
    entries.clear()
  }

  // ── Conflict helpers ────────────────────────────────────────────────────

  function readWorkspaceFile(cwd, relPath) {
    const abs = guard.validPath(relPath) && within(cwd, relPath)
    if (!abs) return { ok: false, error: 'bad-path', message: '这个路径不在仓库里，已忽略。' }
    try {
      guard.checkFile(cwd, relPath)
      const stat = fs.lstatSync(abs)
      if (!stat.isFile()) return { ok: false, error: 'not-file', message: '这不是一个文件。' }
      if (stat.size > 2 * 1024 * 1024) {
        return { ok: false, error: 'too-large', message: '文件太大了（超过 2MB），冲突工具只处理普通源码文件。' }
      }
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(abs))
      return { ok: true, path: relPath, abs, text, version: GPROPOSALS.conflictVersion(text) }
    } catch (err) {
      return { ok: false, error: 'read', message: messageOf(err) }
    }
  }

  function writeWorkspaceFile(abs, text) {
    const tmp = `${abs}.gsp-${randomUUID()}.tmp`
    try {
      fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' })
      fs.renameSync(tmp, abs)
      return { ok: true }
    } catch (err) {
      try { if (err.code !== 'EEXIST') fs.rmSync(tmp, { force: true }) } catch { /* best effort */ }
      return { ok: false, error: messageOf(err) }
    }
  }

  // 普通合并由标记提供对方分支名。变基时 HEAD 指上游及已重放的提交。
  async function conflictSides(executor) {
    const dir = await gitDirPath(executor)
    if (!dir) return {}
    const read = name => {
      try { return fs.readFileSync(path.join(dir, name), 'utf8').trim() } catch { return '' }
    }
    const state = ['rebase-merge', 'rebase-apply'].find(name => fs.existsSync(path.join(dir, name)))
    const replay = read('REBASE_HEAD')
    const head = read('HEAD').replace(/^ref: refs\/heads\//, '')
    if (!state && !replay) return { rebasing: false, oursRef: head }
    const onto = state && read(state + '/onto')
    const branch = state && read(state + '/head-name').replace(/^refs\/heads\//, '')
    const refs = onto && await executor.runSafe(['for-each-ref', '--points-at=' + onto, '--format=%(refname:short)', 'refs/heads', 'refs/remotes'])
    const upstream = refs?.ok && refs.stdout.trim().split('\n').join(', ')
    return {
      rebasing: true,
      oursRef: [upstream || onto?.slice(0, 10), head !== onto && head.slice(0, 10)].filter(Boolean).join(' · '),
      theirsRef: [branch, replay.slice(0, 10)].filter(Boolean).join(' · '),
    }
  }

  // 未合并索引不能写成整仓恢复树。只备份即将被 AI 覆盖的文件及其原始阶段清单，
  // 不把它登记为可整仓还原的恢复点。普通文件仍走包含独立暂存版本的恢复点。
  async function backupUnmerged(executor, file, rows) {
    const dir = await gitDirPath(executor)
    if (!dir) throw new Error('无法定位 Git 管理目录。')
    const base = path.join(dir, 'git-save-point')
    fs.mkdirSync(base, { recursive: true })
    if (!fs.lstatSync(base).isDirectory()) throw new Error('备份目录不可用。')
    const backup = fs.mkdtempSync(path.join(base, 'conflict-'))
    const backupPath = path.join(backup, 'worktree')
    const opts = { flag: 'wx', mode: 0o600 }
    fs.writeFileSync(path.join(backup, 'stages'), rows, opts)
    fs.writeFileSync(backupPath, file.text, opts)
    if (fs.readFileSync(backupPath, 'utf8') !== file.text) throw new Error('冲突备份校验失败。')
    return backupPath
  }

  function refreshConflictQueues(entry, file, result) {
    for (const queue of entry.proposalQueues.values()) {
      queue.items = queue.items.map(p => {
        if (p.kind !== 'conflict' || p.path !== file.path) return p
        return GPROPOSALS.advanceConflictProposal(p, file.text, result)
      }).filter(Boolean)
      queue.stageRetries.delete(file.path)
    }
  }

  async function writeConflict(entry, queue, file, result, proposal, retry) {
    const { cwd, executor } = entry
    const state = {
      cwd, path: file.path, written: Boolean(retry), staged: false, partial: false,
      remaining: GCONFLICT.conflictCount(file.text), applied: [], failed: result.failed || [],
    }
    const fail = (error, message, extra) => ({ ok: false, error, message, ...state, ...extra })
    if (!result.ok || result.rounds === 0 || !result.text.isWellFormed() || Buffer.byteLength(result.text) > 2 * 1024 * 1024) {
      return fail(result.reason || 'no-applied', '无法安全应用冲突选择，请刷新后重试。', { applied: [], failed: result.failed })
    }
    let originalRows
    try {
      const out = await guard.withLockedIndex(executor, async env => {
        const rows = await guard.git(executor,
          ['ls-files', '--stage', '--others', '--exclude-standard', '-z', '--', file.path], { env })
        originalRows = rows
        if (retry && (rows !== retry.rows || queue.stageRetries.get(file.path) !== retry)) {
          queue.stageRetries.delete(file.path)
          return fail('changed', '暂存区已变化，请重新检查文件。')
        }
        const entries = rows.split('\0')
        if (entries.pop() !== '' || !entries.length || entries.some(r =>
          r !== file.path && r.slice(r.indexOf('\t') + 1) !== file.path)) {
          return fail('bad-path', '文件已被忽略或无法确认路径，已停止写入。')
        }
        const unmerged = entries.some(r => /^\d+ [a-f0-9]+ [123]\t/.test(r) && r !== file.path)
        // Git 为了换行放置标记可能给末行补了换行。只核对目标阶段，避免误删手改正文。
        const end = !retry && unmerged && GCONFLICT.selectedEnd(file.text, result)
        if (end) {
          const row = entries.find(r => r.slice(0, r.indexOf('\t')).endsWith(' ' + end.stage))
          if (row) {
            const oid = row.split(' ')[1]
            result.text = end.preserve(await guard.git(executor, ['cat-file', 'blob', oid]))
          }
        }
        if (proposal && unmerged) {
          try {
            state.backupPath = await backupUnmerged(executor, file, rows)
          } catch (err) {
            return fail('recovery-failed', '无法备份，已停止写入。' + messageOf(err))
          }
        } else if (!retry && !unmerged) {
          const protect = await GINTENT.makeRecovery(executor, {
            label: (proposal ? 'AI 解决冲突前：' : '解决冲突前：') + file.path, source: 'auto',
          })
          if (!protect.ok) return fail('recovery-failed', '无法备份，已停止写入。' + protect.reason)
          state.recovery = protect.recovery
        }
        const current = readWorkspaceFile(cwd, file.path)
        if (!current.ok || current.text !== file.text) return fail('changed', '冲突文件已变化，请刷新后重试。')
        if (proposal && findProposal(queue, proposal.id) !== proposal) return fail('stale-proposal', '建议已被替换，请刷新后重试。')
        if (!retry) {
          const written = writeWorkspaceFile(file.abs, result.text)
          if (!written.ok) return fail('write', written.error)
          Object.assign(state, {
            written: true, remaining: result.remaining, applied: result.applied,
            resolved: result.resolved, rounds: result.rounds, partial: result.remaining > 0,
          })
          refreshConflictQueues(entry, file, result)
        }
        if (result.remaining === 0) {
          await guard.git(executor, ['add', '--', file.path], { env })
          const staged = await guard.git(executor, ['ls-files', '--stage', '-z', '--', file.path], { env })
          if (!/^\d+ [a-f0-9]+ 0\t/.test(staged) || staged.slice(staged.indexOf('\t') + 1) !== file.path + '\0' ||
              readWorkspaceFile(cwd, file.path).text !== result.text) throw new Error('暂存内容或磁盘文件已变化。')
        }
        return { ok: true }
      })
      if (!out.ok) return out
      queue.stageRetries.delete(file.path)
      const staged = state.remaining === 0
      const message = staged ? '冲突标记已清除，文件已写入并已暂存。'
        : '已写入 ' + state.applied.length + ' 块，剩余 ' + state.remaining + ' 块，尚未暂存。请继续处理。'
      return { ...state, ok: true, staged, message }
    } catch (err) {
      if (err.code === 'EEXIST' && !originalRows) {
        return fail('index-locked', 'Git 索引被锁定，' + (retry ? '尚未暂存' : '未写入，未暂存') + '。请等待锁释放后重试。',
          { retryToken: retry?.token })
      }
      if (state.written && originalRows && !state.remaining) {
        const pending = retry || { token: randomUUID(), version: GPROPOSALS.conflictVersion(result.text), rows: originalRows }
        queue.stageRetries.set(file.path, pending)
        return fail('stage-failed', '文件已写入，冲突标记已清除，但暂存失败。请重试暂存。' + messageOf(err),
          { retryToken: pending.token, stageError: messageOf(err) })
      }
      return fail('conflict-write', messageOf(err))
    } finally {
      if (state.written) entry.hub.bump('conflict')
    }
  }

  function currentProposals(queue) {
    queue.items = queue.items.filter(p => p.kind !== 'conflict' ||
      readWorkspaceFile(queue.cwd, p.path).version === p.version)
    return queue.items
  }

  async function resolveFile(entry, queue, body) {
    const { cwd } = entry
    const file = readWorkspaceFile(cwd, body.path)
    const refuse = (error, message, extra) => ({
      ok: false, cwd, path: body.path, error, message, written: false, staged: false, applied: [], ...extra,
    })
    if (!file.ok) return refuse(file.error, file.message)
    const parsed = GCONFLICT.parseConflicts(file.text)
    const broken = parsed.blocks.find(b => b.unclosed)
    if (broken) {
      return refuse('unclosed', file.path + ' 第 ' + broken.startLine + ' 行开始的冲突缺少结束标记 >>>>>>>，请先检查原文。',
        { startLine: broken.startLine, blockId: broken.id, remaining: parsed.count })
    }
    let proposal, result, retry
    if (body.action === 'applyConflictProposal') {
      proposal = findProposal(queue, body.id)
      if (proposal?.kind !== 'conflict' || proposal.path !== file.path) {
        return refuse('stale-proposal', '没有对应的冲突建议，合并时可手动选择或重新请求 AI 建议。')
      }
      if (!Array.isArray(body.decisions) || !body.decisions.length) return refuse('no-decisions', '没有可应用的冲突决策。')
      if (proposal.version !== file.version) {
        removeProposal(queue, proposal.id)
        return refuse('stale-proposal', '冲突文件已变化，请重新获取建议。', { remaining: parsed.count })
      }
      const selected = GPROPOSALS.selectConflictDecisions(proposal, body)
      if (!selected) return refuse('stale-proposal', '部分选择与当前建议不符，整批未写入。', { remaining: parsed.count })
      result = GCONFLICT.resolveBlocks(file.text, selected)
    } else if (body.action === 'retryConflictStage') {
      retry = queue.stageRetries.get(file.path)
      if (!retry || retry.token !== body.retryToken || retry.version !== file.version || parsed.count) {
        if (retry && retry.version !== file.version) queue.stageRetries.delete(file.path)
        return refuse('changed', '没有可安全重试的暂存结果，请重新检查文件。', { remaining: parsed.count })
      }
      result = { ok: true, remaining: 0, text: file.text }
    } else {
      if (body.version !== undefined && body.version !== file.version) {
        return refuse('changed', '冲突文件已变化，请刷新后重试。', { remaining: parsed.count })
      }
      const choice = String(body.choice || 'ours')
      result = body.action === 'resolveConflict'
        ? GCONFLICT.resolveBlock(file.text, body.blockId, choice)
        : GCONFLICT.resolveAll(file.text, choice)
    }
    const written = await writeConflict(entry, queue, file, result, proposal, retry)
    if (proposal && written.ok) written.snapshot = await entry.service.snapshot()
    return written
  }

  // ── Agent tool ──────────────────────────────────────────────────────────

  function agentCwd(sessionId) {
    if (sessionId) return rootOf(sessionId)
    // 工具调用没带会话时，用最近一次用户明确选择的仓库兜底。
    if (lastSelectedDir && isDir(lastSelectedDir)) {
      return lastSelectedDir
    }
    const ws = options.turnStore?.getWorkspaceState?.()
    if (ws?.selectedRepo && isDir(ws.selectedRepo)) return ws.selectedRepo
    return defaultRoot()
  }

  async function changedEntries(entry, snapshot) {
    const byPath = (snapshot && snapshot.stats && snapshot.stats.byPath) || {}
    const files = []
    for (const item of snapshot.entries || []) {
      if (item.ignored) continue
      if (item.dir) {
        const expanded = await entry.repository.expandDir(item.path)
        files.push(...expanded.files.filter(f => !f.ignored && !f.dir && f.state !== 'clean').slice(0, 50 - files.length))
      } else {
        files.push(item)
      }
      if (files.length === 50) break
    }
    return files
      .map(item => {
        const stat = byPath[item.path]
        if (!stat || typeof stat !== 'object') return item
        const enriched = { ...item }
        if (Number.isFinite(stat.adds)) enriched.adds = stat.adds
        if (Number.isFinite(stat.dels)) enriched.dels = stat.dels
        return enriched
      })
  }

  async function diffForPath(entry, item, cap) {
    const diffs = []
    if (item.staged) {
      const paths = item.x === 'R' && item.renameFrom ? [item.renameFrom, item.path] : [item.path]
      const staged = await entry.executor.runSafe(['diff', '--cached', '-M', '--unified=2', '--', ...paths], { env: guard.literal })
      if (staged.ok && staged.stdout) diffs.push(staged.stdout)
    }
    if (!item.untracked && (item.unstaged || !item.staged)) {
      const paths = item.y === 'R' && item.renameFrom ? [item.renameFrom, item.path] : [item.path]
      const worktree = await entry.executor.runSafe(['diff', '-M', '--unified=2', '--', ...paths], { env: guard.literal })
      if (worktree.ok && worktree.stdout) diffs.push(worktree.stdout)
    }
    let text = diffs.join('\n')
    // 未跟踪文件没有 git diff：退化成内容前 120 行，让 AI 至少看得到新增了什么。
    if (!text && item.untracked) {
      const abs = within(entry.cwd, item.path)
      if (abs) {
        try {
          const stat = fs.lstatSync(abs)
          if (stat.isFile() && stat.size <= 200 * 1024) {
            const bytes = fs.readFileSync(abs)
            if (!bytes.includes(0)) text = bytes.toString('utf8').split(/\r?\n/).slice(0, 120).map(line => `+${line}`).join('\n')
          }
        } catch {
          /* 二进制/读不了就跳过 */
        }
      }
    }
    if (text.length > cap) text = `${text.slice(0, cap)}\n…（diff 已截断）`
    return text
  }

  async function collectDiffSnippets(entry, entries, limit) {
    const parts = []
    let used = 0
    for (const item of entries.slice(0, 40)) {
      if (used >= limit) break
      const text = await diffForPath(entry, item, Math.min(1800, limit - used))
      if (!text) continue
      const chunk = `### ${item.path}\n${text}`
      parts.push(chunk)
      used += chunk.length + 1
    }
    return parts.join('\n')
  }

  function validIgnorePattern(pattern) {
    if (typeof pattern !== 'string') return false
    const value = pattern.trim()
    if (!value || value.length > 200) return false
    if (/[\0\r\n]/.test(value)) return false
    if (value.startsWith('!')) return false
    if (path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)) return false
    const parts = value.replace(/\\/g, '/').split('/')
    return !parts.includes('..') && value !== '.git' && !value.startsWith('.git/')
  }

  /** 冲突块上下各 8 行，避免把整个大文件塞进 Prompt。 */
  function conflictContext(fileText, blocks) {
    const lines = String(fileText == null ? '' : fileText).split('\n')
    return (blocks || []).map(block => {
      const before = lines.slice(Math.max(0, block.startLine - 9), block.startLine - 1)
      const after = lines.slice(block.endLine, block.endLine + 8)
      return [
        `### 冲突块 #${block.id} 上下文`,
        '前 8 行：',
        before.join('\n') || '（无）',
        '后 8 行：',
        after.join('\n') || '（无）',
      ].join('\n')
    }).join('\n\n')
  }

  function discardRequests(sessionId, kind) {
    const now = Date.now()
    for (const [id, request] of agentRequests) {
      if (now >= request.expiresAt || (sessionId === request.sessionId && (!kind || kind === request.kind))) {
        agentRequests.delete(id)
      }
    }
  }

  async function prepareAgentTask(entry, body, request) {
    const { cwd, service } = entry
    const { kind } = request
    const snapshot = await service.snapshot()
    if (!snapshot.repo) return { ok: false, cwd, error: 'not-repo', message: snapshot.plain || '当前目录不是 Git 仓库。' }
    let prompt = ''
    if (kind === 'smartConflict') {
      let targetPath = body.path
      if (!targetPath) {
        const first = ((snapshot && snapshot.entries) || [])
          .find(item => item && item.state === 'conflict')
        targetPath = first ? first.path : ''
        if (!targetPath) {
          return { ok: false, cwd, error: 'no-conflicts', message: '当前没有冲突文件。' }
        }
      }
      const file = readWorkspaceFile(cwd, targetPath)
      if (!file.ok) return { ok: false, cwd, ...file }
      const parsed = GCONFLICT.parseConflicts(file.text)
      if (!parsed.count) {
        return { ok: false, cwd, error: 'no-conflicts', message: '这个文件里没有冲突块。' }
      }
      request.path = file.path
      request.version = file.version
      prompt = GPROPOSALS.buildSmartConflictPrompt({
        cwd,
        rebasing: snapshot.headState?.mode === 'rebasing',
        path: file.path,
        requestId: request.id,
        blocks: parsed.blocks,
        contextText: conflictContext(file.text, parsed.blocks),
      })
    } else if (kind === 'explainCommit') {
      // 不传 hash 时讲当前 HEAD：客户端「解释这条存档」未选中时也能用。
      const hash = String(body.hash || snapshot.head?.hash || '')
      if (!hash) return { ok: false, cwd, error: 'bad-commit', message: '仓库还没有存档。' }
      const detail = await service.commitDetail(hash)
      if (!detail || detail.error) {
        return { ok: false, cwd, error: 'bad-commit', message: detail?.plain || detail?.error || '找不到这个提交。' }
      }
      try {
        const listed = await service.log(80, 'all')
        const meta = ((listed && listed.commits) || [])
          .find(item => item && (item.hash === detail.hash || String(item.hash || '').startsWith(String(detail.hash || ''))))
        if (meta) {
          detail.subject = meta.subject
          detail.short = meta.short
          detail.date = meta.date
        }
      } catch { /* 元数据缺失时仍可讲解 diff */ }
      prompt = GPROPOSALS.buildExplainCommitPrompt({
        cwd,
        hash: detail.hash || hash,
        detail,
        diffSnippets: detail.text || '',
      })
    } else if (kind === 'refineProposal') {
      const proposalId = String(body.proposalId || '').trim()
      if (!proposalId) return { ok: false, cwd, error: 'no-proposal', message: '缺少要微调的提议 ID。' }
      const old = findProposal(queueFor(entry, request.sessionId), proposalId)
      if (!old) {
        return { ok: false, cwd, error: 'no-proposal', message: '这张提议已经不在队列里，请刷新面板后重试。' }
      }
      const proposalType = old.kind === 'conflict' ? 'conflict' : old.kind === 'commits' ? 'commits' : ''
      if (!proposalType) {
        return { ok: false, cwd, error: 'bad-proposal', message: '只有存档分组和冲突决策的提议可以微调。' }
      }
      const instruction = String(body.instruction || '').trim()
      if (!instruction) return { ok: false, cwd, error: 'no-instruction', message: '请先写下想怎么改。' }
      request.refineOf = old.id
      request.proposalType = proposalType
      if (proposalType === 'conflict') {
        request.path = old.path
        request.version = old.version
        if (readWorkspaceFile(cwd, old.path).version !== old.version) {
          removeProposal(queueFor(entry, request.sessionId), old.id)
          return { ok: false, cwd, error: 'stale-proposal', message: '冲突文件已变化，请重新获取建议。' }
        }
      }
      const cfg = await configFor(entry.executor)
      prompt = GPROPOSALS.buildRefineProposalPrompt({
        proposalId: old.id,
        proposalType,
        originalSummary: summarizeProposalForPrompt(old),
        instruction,
        requestId: request.id,
        commitStyle: cfg.commitStyle,
        commitStyleCustom: cfg.commitStyleCustom,
      })
    } else if (kind === 'nlOrchestrate') {
      const query = String(body.query || '').trim()
      if (!query) return { ok: false, cwd, error: 'no-query', message: '请先输入想让 AI 拆解的操作。' }
      prompt = GPROPOSALS.buildNlOrchestratePrompt({
        query,
        branch: snapshot.branch,
        summary: snapshot.summary,
        requestId: request.id,
      })
    } else if (kind === 'askContext') {
      prompt = GPROPOSALS.buildAskContextPrompt({
        question: body.question,
        view: body.view,
        branch: snapshot.branch,
        selectedFiles: body.selectedFiles,
        diffSnippet: body.diffSnippet,
        commitHash: body.commitHash,
        requestId: request.id,
      })
    } else if (kind === 'summarizeAgentTurn') {
      let diffSnippet = String(body.diffSnippet || '')
      if (!diffSnippet) {
        const entries = await changedEntries(entry, snapshot)
        if (entries.length) diffSnippet = await collectDiffSnippets(entry, entries, 5000)
      }
      let recoveryLabel = String(body.recoveryLabel || '').trim()
      if (!recoveryLabel) {
        const { latestAgentRecovery: latest } = await protection.state(entry, request.sessionId, snapshot)
        recoveryLabel = String(latest?.label || '')
      }
      prompt = GPROPOSALS.buildSummarizeTurnPrompt({
        branch: snapshot.branch,
        summary: snapshot.summary,
        diffSnippet,
        recoveryLabel,
      })
    } else {
      const entries = await changedEntries(entry, snapshot)
      if (!entries.length) {
        return { ok: false, cwd, error: 'no-changes', message: '当前没有未提交改动，不需要分析。' }
      }
      const diffSnippets = await collectDiffSnippets(entry, entries, 6000)
      const cfg = await configFor(entry.executor)
      prompt = kind === 'smartSave'
        ? GPROPOSALS.buildSmartSavePrompt({
            cwd, requestId: request.id,
            branch: snapshot.branch,
            isMerging: !!(await inProgressMode(entry.executor)),
            entries,
            diffSnippets,
            commitStyle: cfg.commitStyle,
            commitStyleCustom: cfg.commitStyleCustom,
          })
        : GPROPOSALS.buildReviewPrompt({
            cwd, requestId: request.id, aiAvailable,
            branch: snapshot.branch,
            entries,
            diffSnippets,
            commitStyle: cfg.commitStyle,
            commitStyleCustom: cfg.commitStyleCustom,
          })
    }
    return { ok: true, prompt }
  }

  function summarizeProposalForPrompt(proposal) {
    if (!proposal) return ''
    if (proposal.kind === 'commits') {
      const groups = (proposal.groups || []).map(group => `${group.message}（${(group.paths || []).length} 个文件）`)
      const exclude = (proposal.exclude || []).map(item => item && item.path).filter(Boolean)
      return `提交分组 ${groups.length} 组：${groups.join('；') || '（空）'}${exclude.length ? `；排除：${exclude.join('、')}` : ''}`
    }
    if (proposal.kind === 'conflict') {
      const count = (proposal.decisions || []).length
      return `冲突文件 ${proposal.path}：已对 ${count} 个冲突块给出选择`
    }
    return String(proposal.summary || proposal.kind || '')
  }

  async function planFor(actionKey, input, snapshot, ex) {
    return GINTENT.buildActionPlan(ex, actionKey, input, snapshot)
  }

  // 通用执行和 AI 提议都必须核对原确认，不能把新探测到的目标当成原目标。
  function checkTarget(body, plan, input, proposal) {
    if (plan.error === 'save-check') {
      return { ok: false, error: plan.error, message: plan.message, result: { ok: false, error: plan.message } }
    }
    if (plan.save && !proposal && body.confirmed !== true) {
      return { ok: false, needConfirm: true, message: '请先确认存档范围。' }
    }
    const draft = GINTENT.STASH_ACTIONS.includes(plan.action)
    const sync = plan.action === 'sync' || plan.action === 'push'
    if (!draft && !sync) return
    if ((draft || input.force) && body.confirmed !== true) {
      return { ok: false, needConfirm: true, danger: GINTENT.isDangerous(plan.action, input) }
    }
    if (draft && (!plan.ok || !input.oid || !input.ref || !input.stashId || input.stashId !== plan.stashId || (proposal &&
        (proposal.plan?.stashId !== plan.stashId || proposal.plan.oid !== plan.oid || proposal.plan.ref !== plan.ref || proposal.plan.subject !== plan.subject)))) {
      const message = plan.message || '草稿已失效，请刷新后重新选择。'
      return { ok: false, error: plan.error || 'stale-stash', message, result: { ok: false, error: message } }
    }
    if (sync && (body.previewId !== undefined || input.force || input.branchName || proposal) &&
        (!plan.previewId || body.previewId !== plan.previewId)) {
      const message = '同步目标或提交已变化，或无法核实远端，请重新预览并确认。'
      return { ok: false, error: 'stale-plan', message, result: { ok: false, error: message } }
    }
  }

  function withJsonOutput(execute) {
    // DSH validates lossless JSON before rendering. Repository objects have
    // optional undefined fields which the HTTP response already omits.
    return async (args, execCtx) => JSON.parse(JSON.stringify(await execute(args, execCtx)))
  }

  const toolDefinition = {
    name: 'git_save_point',
    description:
      'Inspect and protect the git workspace of the current project. Read-only actions ' +
      '(snapshot, log, diff, branches, conflicts, recoveries, stashList, graph, compare) and safe ' +
      'actions (checkpoint, create_branch, suggest_message) may run directly. Proposal actions ' +
      '(propose_commits, propose_conflict_resolution, propose_action) only queue a structured ' +
      'proposal for the human to confirm. Destructive actions ' +
      '(discard, revert, restore, rollback, resetHard, clean, delete_branch, force push, stashDrop) ' +
      'are user-only: this tool never executes them, it only returns the plan so the human can ' +
      'confirm in the Git Save Point panel. Always call the matching proposal action after analysing ' +
      'a smart-save / conflict-resolution task; never run git commit / git add yourself.',
    parameters: {
      type: 'object',
      properties: {
        requestId: { type: 'string', description: 'For a Git Save Point panel task, copy its requestId into every git_save_point call.' },
        action: {
          type: 'string',
          description: 'snapshot | log | diff | branches | conflicts | recoveries | stashList | checkpoint | create_branch | suggest_message | graph | compare | propose_commits | propose_conflict_resolution | propose_action, or a destructive action to preview.',
          enum: [
            'snapshot', 'log', 'diff', 'branches', 'conflicts', 'recoveries', 'stashList',
            'checkpoint', 'create_branch', 'suggest_message', 'graph', 'compare',
            'propose_commits', 'propose_conflict_resolution', 'propose_action',
            'discard', 'revert', 'restore', 'rollback', 'resetHard', 'clean', 'delete_branch', 'force_push', 'stashDrop',
          ],
        },
        path: { type: 'string', description: 'File path for diff / conflicts.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Paths for destructive previews.' },
        branch: { type: 'string', description: 'Branch name for create_branch / delete_branch or destination for force_push.' },
        ref: { type: 'string', description: 'Stash entry from stashList for stashDrop.' },
        oid: { type: 'string', description: 'Full object ID of that stash entry.' },
        hash: { type: 'string', description: 'Commit hash for compare / explain.' },
        from: { type: 'string', description: 'Base commit for compare.' },
        to: { type: 'string', description: 'Target commit for compare.' },
        limit: { type: 'number', description: 'How many commits to return for log / graph.' },
        scope: { type: 'string', description: 'all or current (log / graph).' },
        message: { type: 'string', description: 'Commit message hint for suggest_message.' },
        label: { type: 'string', description: 'Label for checkpoint.' },
        summary: { type: 'string', description: 'One-line summary for a proposal.' },
        splitRecommended: { type: 'boolean', description: 'Whether splitting into multiple commits is recommended.' },
        groups: {
          type: 'array',
          description: 'Commit groups for propose_commits.',
          items: {
            type: 'object',
            properties: {
              message: { type: 'string' },
              reason: { type: 'string' },
              paths: { type: 'array', items: { type: 'string' } },
            },
            required: ['message', 'paths'],
          },
        },
        exclude: {
          type: 'array',
          description: 'Files that should stay out of this commit.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              reason: { type: 'string' },
              gitignore: { type: 'boolean' },
            },
          },
        },
        decisions: {
          type: 'array',
          description: 'Per-block conflict decisions for propose_conflict_resolution.',
          items: {
            type: 'object',
            properties: {
              blockId: { type: 'number' },
              choice: { type: 'string' },
              customText: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['blockId', 'choice'],
          },
        },
        actionKey: { type: 'string', description: 'Action key for propose_action.' },
        input: { type: 'object', description: 'Action input for propose_action.' },
        reason: { type: 'string', description: 'Why this proposal is recommended.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    execute: withJsonOutput(async (args, execCtx) => {
      const action = String(args?.action || '')
      const [sessionId = '', otherSession] = sessionIds(execCtx)
      if (otherSession) {
        return { ok: false, error: 'wrong-session', message: '工具上下文中的会话标识不一致。' }
      }
      const requestId = args?.requestId
      discardRequests()
      const pending = agentRequests.get(requestId)
      if (requestId !== undefined) {
        if (!pending || !pending.ready || pending.sessionId !== sessionId || entryKey(rootOf(sessionId)) !== entryKey(pending.cwd)) {
          return { ok: false, error: 'stale-request', message: '这个请求已过期、已被替换，或不属于当前会话和仓库。' }
        }
        if (action !== expectedProposalAction(pending) && !READ_TOOL_ACTIONS.has(action)) {
          return { ok: false, error: 'wrong-action', message: '这个工具操作与面板请求的任务类型不符。' }
        }
        if (action === 'propose_conflict_resolution' && args.path !== pending.path) {
          return { ok: false, error: 'wrong-path', message: '这条冲突提议的文件与面板所选文件不符。' }
        }
      } else if (Array.from(agentRequests.values()).some(r => r.sessionId === sessionId && action === expectedProposalAction(r))) {
        return { ok: false, error: 'request-id-required', message: '请带上面板任务提示中的 requestId 再提交提议。' }
      }
      const cwd = requestId ? pending.cwd : agentCwd(sessionId)
      const entry = entryFor(cwd)
      const queue = queueFor(entry, sessionId)
      const { service, executor } = entry

      if (DESTRUCTIVE_ACTIONS.has(action)) {
        const snapshot = await service.snapshot()
        const actionKey = action === 'delete_branch' ? 'branchDelete' : action === 'force_push' ? 'push' : action
        const input = action === 'delete_branch'
          ? { branchName: String(args?.branch || ''), force: true }
          : action === 'force_push'
            ? { force: true, ...(args?.branch ? { branchName: String(args.branch) } : {}) }
            : action === 'stashDrop' ? { ref: args?.ref || 'stash@{0}', oid: args?.oid }
            : { paths: Array.isArray(args?.paths) ? args.paths : undefined, hash: String(args?.hash || '') }
        const plan = await planFor(actionKey, input, snapshot, executor)
        // 破坏性操作永不执行，但顺带进「待你确认」队列，避免 Agent 的意图丢失。
        const proposal = addProposal(queue, {
          kind: 'action',
          actionKey,
          input,
          plan,
          danger: true,
          needInput: !plan.ok,
          missing: plan.missing || [],
          reason: String(args?.reason || 'user-only'),
        })
        return {
          ok: false,
          cwd,
          requiresUserConfirmation: true,
          reason: 'user-only',
          message: '这是破坏性操作，Agent 不能直接执行。请在 Git Save Point 面板里由你确认。',
          plan,
          proposalId: proposal.id,
        }
      }

      switch (action) {
        case 'snapshot': {
          const snapshot = await service.snapshot()
          return { ok: true, cwd, snapshot }
        }
        case 'log': {
          const log = await service.log(args?.limit, 'all')
          return { ok: true, cwd, log }
        }
        case 'diff': {
          const diff = await service.fileDiff(String(args?.path || ''), 'worktree')
          return { ok: !diff.error, cwd, diff }
        }
        case 'branches': {
          const snapshot = await service.snapshot()
          return {
            ok: true,
            cwd,
            current: snapshot.branch,
            detached: snapshot.detached,
            branches: snapshot.branches,
            aheadBehind: snapshot.aheadBehind,
          }
        }
        case 'conflicts': {
          const file = readWorkspaceFile(cwd, String(args?.path || ''))
          if (!file.ok) return file
          queue.conflictReads.set(file.path, file.version)
          return { ok: true, cwd, path: file.path, version: file.version, ...GCONFLICT.summarize(file.text), ...await conflictSides(executor) }
        }
        case 'recoveries': {
          try {
            return { ok: true, cwd, list: await GINTENT.loadRecoveries(executor) }
          } catch (err) {
            return { ok: false, cwd, reason: messageOf(err) }
          }
        }
        case 'stashList': {
          const stashes = await service.stashList()
          return { ok: !stashes.error, cwd, stashes }
        }
        case 'checkpoint': {
          const result = await GINTENT.makeRecovery(executor, {
            label: String(args?.label || 'Agent 主动存档'),
            source: 'agent',
          })
          if (result.recovery) {
            protection.explicit(entry, sessionId, result.recovery)
            entry.hub.bump('checkpoint')
          }
          return { ok: result.ok, cwd, checkpoint: result.recovery || null, reason: result.reason || null }
        }
        case 'create_branch': {
          const snapshot = await service.snapshot()
          const plan = await planFor('branch', { branchName: String(args?.branch || '') }, snapshot, executor)
          if (!plan.ok) return { ok: false, cwd, needInput: true, missing: plan.missing || [], error: plan.error, message: plan.message }
          const result = await GINTENT.executePlan(executor, plan, { confirmed: true })
          return { ok: result.ok, cwd, result, plan }
        }
        case 'suggest_message': {
          const snapshot = await service.snapshot()
          const suggestion = GMSG.generateCommitMessage(snapshot)
          return { ok: true, cwd, suggestion }
        }
        case 'graph': {
          const graph = await service.graph(args?.limit, args?.scope === 'current' ? 'current' : 'all')
          return { ok: !graph.error, cwd, graph }
        }
        case 'compare': {
          const compare = await service.compareCommits(args?.from, args?.to)
          return { ok: !compare.error, cwd, compare }
        }
        case 'propose_commits': {
          const normalized = GPROPOSALS.normalizeCommitProposal(cwd, args, {
            isMerging: !!(await inProgressMode(executor)),
          })
          if (!normalized.ok) {
            return { ok: false, cwd, error: normalized.error, message: normalized.message }
          }
          let review
          try {
            review = await previewGroups(executor, normalized.proposal.groups, { draft: true })
          } catch (error) {
            if (error.code === 'rename-check') return { ok: false, cwd, error: error.code, message: messageOf(error) }
            // 缺失路径等不可执行的建议仍可退回 AI 微调，禁止事后按新文件执行。
            review = { error: messageOf(error) }
            normalized.proposal.warnings.push(review.error)
          }
          const taskKind = pending?.kind
          const proposal = addProposal(queue, { ...normalized.proposal, source: 'agent', taskKind, requestId },
            GPROPOSALS.replaceForProposal('commits', { refineOf: pending?.refineOf, taskKind }))
          commitReviews.set(proposal, review)
          if (requestId) agentRequests.delete(requestId)
          return {
            ok: true, cwd, proposal, proposalId: proposal.id,
            warnings: normalized.proposal.warnings,
          }
        }
        case 'propose_conflict_resolution': {
          const sides = await conflictSides(executor)
          const file = readWorkspaceFile(cwd, args?.path)
          if (!file.ok) return { ok: false, cwd, ...file }
          const expected = pending?.version || queue.conflictReads.get(file.path)
          if ((expected && expected !== file.version) || (args.version !== undefined && args.version !== file.version) ||
              (requestId && pending !== agentRequests.get(requestId))) {
            return { ok: false, cwd, error: 'stale-proposal', message: '冲突文件或请求已变化，请重新读取冲突块再给出建议。' }
          }
          const normalized = GPROPOSALS.normalizeConflictProposal(file.path, file.text, args)
          if (!normalized.ok) {
            return { ok: false, cwd, error: normalized.error, message: normalized.message }
          }
          const proposal = addProposal(
            queue,
            { ...normalized.proposal, ...sides, source: 'agent', requestId },
            GPROPOSALS.replaceForProposal('conflict', { refineOf: pending?.refineOf, path: normalized.proposal.path }),
          )
          if (requestId) agentRequests.delete(requestId)
          return {
            ok: true, cwd, proposal, proposalId: proposal.id,
            warnings: normalized.proposal.warnings,
          }
        }
        case 'propose_action': {
          const actionKey = String(args?.actionKey || '')
          if (!actionKey) {
            return { ok: false, cwd, error: 'no-action', message: 'propose_action 需要 actionKey。' }
          }
          if (!Object.prototype.hasOwnProperty.call(GINTENT.NL_ACTIONS, actionKey)) {
            return {
              ok: false, cwd, error: 'bad-action',
              message: `不支持的 action：${actionKey}`,
              allowed: Object.keys(GINTENT.NL_ACTIONS),
            }
          }
          const input = args?.input && typeof args.input === 'object' ? args.input : {}
          const snapshot = await service.snapshot()
          const plan = await planFor(actionKey, input, snapshot, executor)
          const danger = Boolean(
            plan.danger || GINTENT.isDangerous(actionKey, input) || DESTRUCTIVE_ACTIONS.has(actionKey),
          )
          const proposal = addProposal(queue, {
            kind: 'action', actionKey, input, plan, danger,
            needInput: !plan.ok, missing: plan.missing || [],
            reason: String(args?.reason || ''),
          })
          return { ok: true, cwd, proposal, proposalId: proposal.id, plan }
        }
        default:
          return { ok: false, error: 'unknown-action', message: `不认识的 action：${action}`, allowed: [...SAFE_TOOL_ACTIONS] }
      }
    }),
  }

  const aiAvailable = options.aiAvailable !== false
  const toolUnavailableReason = '当前宿主未提供工具注册服务。'

  // ── HTTP API ────────────────────────────────────────────────────────────

  async function applyCommitProposal(entry, queue, body) {
    const { cwd, service, executor, hub } = entry
    const requestedId = String(body.id || '')
    const queued = requestedId ? findProposal(queue, requestedId) : null
    if (requestedId && queued?.kind !== 'commits') return { ok: false, cwd, error: 'not-found', message: '当前会话和仓库里没有这条存档提议。' }
    const rawGroups = Array.isArray(body.groups) ? body.groups : (queued?.groups || [])
    const isMerging = !!(await inProgressMode(executor))
    const normalized = GPROPOSALS.normalizeCommitProposal(cwd, {
      groups: rawGroups,
      summary: body.summary || queued?.summary,
      exclude: body.exclude || queued?.exclude,
    }, { isMerging })
    if (!normalized.ok) {
      return { ok: false, cwd, error: normalized.error, message: normalized.message }
    }
    const groups = normalized.proposal.groups
    if (isMerging) {
      return { ok: false, cwd, error: 'in-progress', message: '请先完成当前合并、变基或拣选，再执行分组存档。' }
    }
    const previous = commitReviews.get(queued)
    const stale = async message => ({
      ok: false, cwd, error: 'stale-proposal', message: message || '方案已变化，请重新生成存档方案。',
      targetBranch: previous?.branch, actualBranch: await branchOf(executor).catch(() => null),
      status: 'not-committed', completed: [], remaining: queued?.groups || groups,
      nextStep: '请核对当前分支和版本后重新生成存档方案。',
    })
    // 当前会话已有待审阅的方案时，省略 id 也不能绕过这份方案的版本校验。
    if (!requestedId && queue.items.some(item => item.kind === 'commits')) return stale()
    // 可整组勾选或修改说明。不能用相同 id 或说明替换路径，也不接受已完成的组重放。
    const key = group => group.paths.join('\0')
    const pending = new Map((queued?.groups || []).map(group => [key(group), group]))
    if (queued && (!previous || previous.error || groups.some(group => !pending.has(key(group))))) {
      return stale(previous?.error)
    }
    let preview
    try {
      preview = await previewGroups(executor, groups, { previous, reviewed: queued?.groups, id: requestedId })
      savePlan.authorize(preview, body.token, body.riskConfirmed)
    } catch (error) {
      if (error.code === 'rename-check') return { ok: false, cwd, error: error.code, message: messageOf(error) }
      if (error.code === 'save-risk') {
        return { ok: false, cwd, error: error.code, token: error.token, warnings: error.warnings, message: messageOf(error) }
      }
      return stale(messageOf(error))
    }
    if (queued && findProposal(queue, requestedId) !== queued) return stale()
    const protect = await GINTENT.makeRecovery(executor, {
      label: 'AI 智能存档前保护点',
      source: 'auto',
    })
    if (!protect.ok || !protect.recovery?.indexTree || !protect.recovery.tree) {
      const message = protect.reason === 'nothing-to-save'
        ? '当前没有可存档的改动，请重新检查方案。'
        : '无法建立存档前保护点，已停止提交。' + (protect.reason || '')
      return { ok: false, cwd, error: 'recovery-failed', message }
    }
    if (protect.recovery.head !== preview.head || (queued && findProposal(queue, requestedId) !== queued)) return stale()
    const logs = []
    const completed = []
    const skipped = []
    let failed = null
    let needsConfig = null
    // 保留未选组和未完成组在原方案中的顺序，保留改过的说明。
    for (const group of groups) pending.set(key(group), group)
    let head = protect.recovery.head
    for (const group of groups) {
      let result
      try {
        result = await commitGroup(executor, group, protect.recovery, head, preview)
      } catch (error) {
        failed = failureOf(group, { error }, '提交失败')
        failed.committed = false
        needsConfig = failed.needsConfig
        break
      }
      pending.delete(key(group))
      if (!result) {
        skipped.push({ message: group.message, paths: group.paths, reason: 'nothing-to-commit' })
        logs.push({ group: group.message, skipped: true })
        continue
      }
      head = result.hash
      completed.push({ message: group.message, paths: result.paths, renames: group.renames, hash: head,
        branch: result.branch, synced: result.synced })
      logs.push({ group: group.message, hash: head })
      if (result.error) {
        failed = failureOf(group, null, result.error)
        failed.committed = true
        break
      }
    }

    const remaining = [...pending.values()]
    if (queued) {
      const target = findProposal(queue, queued.id)
      if (target) {
        if (remaining.length > 0) {
          target.groups = remaining
          // 只推进我们刚创建的 HEAD，剩余组仍须匹配原审阅时的内容。
          previous.head = head
          entry.hub.bump('proposal')
        } else {
          queue.items = queue.items.filter(proposal => proposal.id !== target.id)
          entry.hub.bump('proposal')
        }
      }
    }
    hub.bump('execute')
    const fresh = await service.snapshot()
    return {
      ok: !failed, cwd, completed, skipped, failed,
      targetBranch: preview.branch, actualBranch: await branchOf(executor).catch(() => null),
      status: failed?.committed ? 'committed-unsynced' : !failed ? 'complete' : completed.length ? 'partial' : 'not-committed',
      nextStep: !failed ? null : failed.committed
        ? '请先核对已生成的提交及暂存内容，不要重复提交已完成的组。'
        : '请核对分支和文件，处理报错后只重试剩余组。',
      remaining, needsConfig, logs,
      recovery: protect?.recovery || null,
      snapshot: fresh,
    }
  }

  const isRollback = action => action === 'rollback' || action === 'rollbackSave'

  // 读档新建在 buildActionPlan 绑定分支和历史树。执行时在索引锁内核对目标、清单及备份，
  // 无需在锁外另算一遍全仓 Diff 和存档范围。
  async function planningSnapshot(service, action) {
    // 快存计划直接使用本次候选树的范围，无需再次读取仅用于展示的全仓快照。
    if (isRollback(action) || action === 'save') return {}
    const snapshot = await service.snapshot()
    if (snapshot.error) throw new Error(snapshot.plain)
    return snapshot
  }

  async function executeAndRefresh(entry, queue, body, plan, options, proposal) {
    const id = isRollback(plan.action) && typeof body.progressId === 'string' && body.progressId
    if (id) {
      queue.progress ||= new Map()
      options.onProgress = step => queue.progress.set(id, step)
    }
    try {
      const result = await GINTENT.executePlan(entry.executor, plan, options)
      if (proposal && result.code === 'save-risk') return { result }
      if (proposal && (result.ok || result.committed || result.applied || (plan.action === 'stash' &&
          ['stash-incomplete', 'stash-unknown', 'stash-replayed'].includes(result.code)))) removeProposal(queue, proposal.id)
      entry.hub.bump('execute')
      options.onProgress?.({ phase: 'refresh' })
      return { result, fresh: await entry.service.snapshot() }
    } finally {
      if (id) queue.progress.delete(id)
    }
  }

  async function handleApi(body) {
    const action = typeof body?.action === 'string' ? body.action : ''
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
    const cwd = rootOf(sessionId)
    const entry = entryFor(cwd)
    const queue = queueFor(entry, sessionId)
    const proposal = action === 'applyActionProposal' && findProposal(queue, String(body.id || ''))
    const key = proposal ? proposal.actionKey : action === 'execute' && body.actionKey
    const saving = action === 'applyCommitProposal' || action === 'amendLastSave' ||
      key === 'save' || key === 'rollbackSave' || (key === 'switchBranch' && (body.input?.mode ?? proposal?.input?.mode) === 'save')
    const run = () => handleRequest(entry, queue, body, action, sessionId)
    if (!saving) return run()
    if (entry.applyingCommits) {
      return { ok: false, cwd, error: 'busy', message: '这个仓库正在存档，请等它完成后重试。' }
    }
    entry.applyingCommits = true
    try {
      return await run()
    } finally {
      entry.applyingCommits = false
    }
  }

  async function handleRequest(entry, queue, body, action, sessionId) {
    const { cwd, service, executor, hub } = entry
    switch (action) {
      case 'browse': {
        const sessionRoot = allowedRoot(sessionId)
        const target = body && typeof body.dir === 'string' && body.dir.trim()
          ? path.resolve(body.dir.trim())
          : path.resolve(rootOf(sessionId))
        let stat = null
        try {
          stat = fs.statSync(target)
        } catch {
          return { ok: false, cwd, error: 'missing', message: '目录不存在或没有权限：' + target }
        }
        if (!stat.isDirectory()) return { ok: false, cwd, error: 'not-dir', message: '这不是一个目录' }
        const SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.idea', '.vscode', 'dist', 'build', 'out', '.next', 'target', '$RECYCLE.BIN', 'System Volume Information'])
        let names = []
        try {
          names = fs.readdirSync(target, { withFileTypes: true })
            .filter(d => d.isDirectory() && !SKIP.has(d.name))
            .map(d => d.name)
            .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
        } catch {
          return { ok: false, cwd, error: 'unreadable', message: '这个目录读不了（权限不足）' }
        }
        const LIMIT = 200
        const dirs = names.slice(0, LIMIT).map(name => {
          const abs = path.join(target, name)
          return { name, path: abs, isRepo: isRepoDir(abs) }
        })
        const up = path.dirname(target)
        const parent = up && !samePath(up, target) ? up : null
        const rel = insidePath(sessionRoot, target)
          ? path.relative(sessionRoot, target).split(path.sep).filter(Boolean)
          : []
        return {
          ok: true,
          cwd,
          dir: target,
          root: path.resolve(sessionRoot),
          parent,
          isRepo: isRepoDir(target),
          dirs,
          repos: dirs.filter(d => d.isRepo),
          quickRepos: quickRepos(),
          truncated: names.length > LIMIT,
          selected: dirSelections.get(sessionId || '') || rootOf(sessionId) || null,
          rel,
        }
      }
      case 'selectRepo': {
        const sessionRoot = allowedRoot(sessionId)
        const key = sessionId || ''
        const raw = body && typeof body.dir === 'string' ? body.dir.trim() : ''
        const target = raw ? path.resolve(raw) : path.resolve(sessionRoot)
        if (!isDir(target)) {
          return { ok: false, cwd, error: 'missing', message: '目录不存在或不是文件夹：' + target }
        }
        const backToRoot = !raw
        if (!backToRoot && !isRepoDir(target)) {
          return { ok: false, cwd, error: 'not-repo', message: '这个目录还不是 Git 仓库，请先点击「在这里开启版本保护」或选择包含 .git 的目录' }
        }
        if (backToRoot) dirSelections.delete(key)
        else dirSelections.set(key, target)
        lastSelectedDir = backToRoot ? null : target
        options.turnStore?.setSelectedRepo?.(backToRoot ? '' : target)
        const next = rootOf(sessionId)
        if (entryKey(cwd) !== entryKey(next)) {
          discardRequests(sessionId)
          entry.hub.bump('switch-repo')
        }
        const nextEntry = entryFor(next)
        const snapshot = await nextEntry.service.snapshot()
        return {
          ok: true, cwd: nextEntry.cwd, selected: backToRoot ? null : target, snapshot,
          version: nextEntry.hub.version(), config: await configFor(nextEntry.executor),
        }
      }
      case 'snapshot': {
        // 读取中途发生的变化必须留给下一次 waitChange，不可提前确认。
        const version = hub.version()
        const snapshot = await service.snapshot()
        if (snapshot.error) return { ok: false, cwd, error: { code: snapshot.kind || 'snapshot', message: snapshot.plain } }
        const agent = await protection.state(entry, sessionId, snapshot)
        return {
          ok: true, cwd: entry.cwd, snapshot, version, config: await configFor(executor),
          proposals: currentProposals(queue),
          ...agent, aiAvailable,
          latestCommit: snapshot.head ? { subject: snapshot.head.subject, date: snapshot.head.date } : null,
        }
      }
      case 'preSaveCheck':
      case 'ignoreSaveWarnings': {
        const inspect = async () => {
          if (!body.amend) return savePlan.previewSave(executor)
          const preview = await service.amendPreview(body)
          if (!preview.ok) throw new Error(preview.plain)
          return preview
        }
        try {
          const plan = await inspect()
          await savePlan.checkView(executor, plan, body.expectedToken)
          if (action === 'preSaveCheck') return { ok: true, cwd, ...plan }
          savePlan.ignoreWarnings(executor, plan, body.token)
          hub.bump('gitignore')
          const next = await inspect()
          if (plan.warnings.some(w => next.paths.includes(w.path))) {
            return { ok: false, cwd, error: 'still-included', message: '写入忽略规则后仍有风险文件待提交，请检查工作区和暂存区。' }
          }
          return { ok: true, cwd, ...next }
        } catch (error) {
          return { ok: false, cwd, error: error.code || 'save-check', message: messageOf(error) }
        }
      }
      case 'versionCheck': {
        return {
          ok: true,
          cwd,
          version: hub.version(),
          proposalCount: currentProposals(queue).length,
          config: await configFor(executor),
        }
      }
      case 'waitChange': {
        const waited = await hub.wait(body.version, body.timeoutMs)
        return { ok: true, cwd, ...waited, config: await configFor(executor) }
      }
      case 'config': {
        const patch = {}
        if (typeof body.autoCheckpointBeforeAgent === 'boolean') {
          patch.autoCheckpointBeforeAgent = body.autoCheckpointBeforeAgent
        }
        if (typeof body.uiMode === 'string') {
          const nextMode = body.uiMode.trim()
          if (nextMode === 'plain' || nextMode === 'git') {
            patch.uiMode = nextMode
          }
        }
        if (typeof body.commitStyle === 'string') {
          const nextStyle = body.commitStyle.trim()
          if (!GSTYLE.VALID_STYLES.has(nextStyle)) {
            return { ok: false, cwd, error: 'bad-style', message: '不支持的提交说明风格。' }
          }
          patch.commitStyle = nextStyle
        }
        if (typeof body.commitStyleCustom === 'string') {
          patch.commitStyleCustom = body.commitStyleCustom.trim().slice(0, GSTYLE.CUSTOM_LIMIT)
        }
        if (Object.keys(patch).length > 0) {
          try {
            writeConfig(await gitDirPath(executor), patch)
          } catch (err) {
            return { ok: false, cwd, error: 'config-write-failed', message: '无法保存仓库配置。' + messageOf(err) }
          }
          hub.bump('config')
        }
        return { ok: true, cwd, config: await configFor(executor) }
      }
      case 'expandDir': {
        const result = await service.expandDir(String(body.dir ?? ''))
        return { ok: true, cwd, result }
      }
      case 'fileDiff': {
        const filePath = String(body.path ?? '')
        const mode = body.mode === 'staged' ? 'staged' : 'worktree'
        const diff = await service.fileDiff(filePath, mode)
        return { ok: true, cwd, diff }
      }
      case 'conflicts': {
        const file = readWorkspaceFile(cwd, String(body.path ?? ''))
        if (!file.ok) return { ok: false, cwd, ...file }
        const summary = GCONFLICT.summarize(file.text)
        const retry = queue.stageRetries.get(file.path)
        if (retry && retry.version !== file.version) queue.stageRetries.delete(file.path)
        return {
          ok: true, cwd, path: file.path, version: file.version, ...summary,
          ...(summary.count ? await conflictSides(executor) : {}),
          retryToken: queue.stageRetries.get(file.path)?.token,
          // 冲突原文（截断）给「发给 AI 诊断」用，前端不再自己读文件。
          text: file.text.length > 20000 ? file.text.slice(0, 20000) : file.text,
          truncated: file.text.length > 20000,
        }
      }
      case 'retryConflictStage':
      case 'applyConflictProposal':
      case 'resolveConflict':
      case 'resolveAllConflicts': {
        const result = await resolveFile(entry, queue, body)
        return { ...result, proposals: currentProposals(queue) }
      }
      case 'checkpoint': {
        const result = await GINTENT.makeRecovery(executor, {
          label: String(body.label || '手动存档'),
          source: 'manual',
        })
        if (result?.recovery) hub.bump('checkpoint')
        return { ok: result.ok !== false, cwd, ...result }
      }
      case 'agentTask': {
        const kind = String(body.kind || '')
        const kinds = ['smartSave', 'smartConflict', 'reviewChanges', 'explainCommit', 'askContext', 'refineProposal', 'nlOrchestrate', 'summarizeAgentTurn']
        if (!kinds.includes(kind)) {
          return { ok: false, cwd, error: 'bad-kind', message: '未知的 AI 任务类型。' }
        }
        const needsTool = kind === 'smartSave' || kind === 'smartConflict' || kind === 'refineProposal' || kind === 'nlOrchestrate'
        const previewable = kind === 'askContext' || kind === 'summarizeAgentTurn' || kind === 'refineProposal' || kind === 'nlOrchestrate'
        // 没有会话（或显式 preview）时，退化成可复制的 Prompt，而不是把任务丢掉。
        const previewOnly = body.preview === true || !sessionId
        if (!sessionId && !previewable) {
          return { ok: false, cwd, error: 'no-session', message: '请先打开要接收 AI 任务的会话。' }
        }
        if (!previewOnly && !aiAvailable && needsTool) {
          return { ok: false, cwd, error: 'tool-unavailable', message: `git_save_point 工具不可用：${toolUnavailableReason}` }
        }
        if (previewOnly) {
          const pseudo = {
            id: randomUUID(),
            sessionId: sessionId || '',
            kind,
            cwd: entry.cwd,
            preview: true,
            expiresAt: Date.now() + REQUEST_TTL_MS,
          }
          const result = await prepareAgentTask(entry, body, pseudo)
          if (!result.ok) return result
          return {
            ok: true, kind, prompt: result.prompt, preview: true,
            cwd: entry.cwd, sessionId: sessionId || null,
            message: sessionId ? '已按预览模式生成 Prompt。' : '当前没有可注入的会话，以下是可复制的 Prompt。',
          }
        }
        discardRequests(sessionId, kind)
        const request = { id: randomUUID(), sessionId, kind, cwd: entry.cwd, expiresAt: Date.now() + REQUEST_TTL_MS }
        agentRequests.set(request.id, request)
        try {
          const result = await prepareAgentTask(entry, body, request)
          if (!result.ok) return result
          if (!agentRequests.has(request.id) || Date.now() >= request.expiresAt || entryKey(rootOf(sessionId)) !== entryKey(cwd)) {
            return { ok: false, cwd, error: 'stale-request', message: '准备任务期间，仓库或请求已切换。' }
          }
          request.ready = true
          return { ok: true, kind, prompt: result.prompt, requestId: request.id, cwd: request.cwd, sessionId }
        } finally {
          if (!request.ready) agentRequests.delete(request.id)
        }
      }
      case 'diagnose': {
        const kind = body.kind === 'conflict' ? 'conflict' : body.kind === 'nl' ? 'nl' : 'error'
        let prompt = ''
        let note = ''
        // 整理上下文失败也不能 500：拼一段兜底 prompt 让前端仍能发给 AI。
        try {
          if (kind === 'conflict') {
            prompt = GCONFLICT.buildDiagnosisPrompt({
              rebasing: Boolean(body.rebasing),
              path: String(body.path || ''),
              count: Number(body.count || 0),
              text: String(body.text || ''),
            })
          } else if (kind === 'nl') {
            const snap = await service.snapshot()
            const changed = ((snap && snap.entries) || []).filter(e => e && !e.ignored).slice(0, 30)
            const fileLines = changed.length
              ? changed.map(e => `- [${e.state}] ${e.path}`).join('\n')
              : '（当前没有未提交变更）'
            prompt = [
              '我在 Git Save Point 自然语言指令栏输入了一句需要你帮忙判断和处理的 Git 需求：',
              `用户指令：${String(body.text || '').trim()}`,
              `当前代码仓：${cwd}`,
              snap && snap.branch ? `当前分支：${snap.branch}` : '',
              `当前待处理文件（共 ${((snap && snap.summary && snap.summary.changed) || 0)} 项，最多列出前 30 项）：`,
              fileLines,
              '请结合仓库现状帮我完成（如需排除临时/无关文件，请先合理更新 .gitignore 或按需暂存再存档）；涉及删除文件、重置历史或强推等高风险操作前请先向我确认。',
            ].filter(Boolean).join('\n')
          } else {
            prompt = [
              '我在用 Git Save Point 操作 Git 时遇到报错，需要你帮我判断原因并给出修复步骤。',
              body.raw ? `原始报错：${String(body.raw).slice(0, 2000)}` : '',
              body.plain ? `白话解释：${String(body.plain)}` : '',
              body.action ? `我当时想做的事：${String(body.action)}` : '',
              '请用中文说明：①为什么失败 ②最稳妥的修复步骤 ③以后怎么避免。',
            ].filter(Boolean).join('\n')
          }
        } catch (err) {
          note = messageOf(err)
          prompt = `我在 Git Save Point 里请求 AI 诊断，但整理上下文时出错了（${note}）。请根据下面这条信息帮我判断下一步怎么排查。`
        }
        // 在 AGY MCP App 中，前端通过 app.sendMessage() 直接向当前对话发消息。
        return { ok: true, cwd, injected: false, note, prompt }
      }
      case 'log': {
        const log = await service.log(body.limit, body.scope === 'current' ? 'current' : 'all')
        return { ok: true, cwd, log }
      }
      case 'graph': {
        const graph = await service.graph(body.limit, body.scope === 'current' ? 'current' : 'all')
        return { ok: !graph.error, cwd, graph }
      }
      case 'historySearch': {
        const result = await service.searchLog(body.keyword, body.limit, body.scope === 'current' ? 'current' : 'all')
        return { ok: result.ok !== false, cwd, result }
      }
      case 'compareCommits': {
        const compare = await service.compareCommits(body.from, body.to)
        return { ok: !compare.error, cwd, compare }
      }
      case 'compareFile': {
        const file = await service.compareFile(body.from, body.to, String(body.path ?? ''))
        return { ok: !file.error, cwd, file }
      }
      case 'restoreFile': {
        const hash = String(body.hash ?? '')
        const restored = await service.restoreFile(hash, body.path)
        if (!restored.ok) return { ok: false, cwd, restored, error: restored.error, message: restored.plain }
        hub.bump('restore-file')
        const fresh = await service.snapshot()
        return {
          ok: !!restored.ok, cwd, restored, snapshot: fresh,
          recoveryId: restored.recoveryId,
        }
      }
      case 'undoLastSave': {
        // 专用路由：仓库/分支/HEAD 由客户端带入，宿主只用于核对；实际状态以重新读取为准。
        const undone = await service.undoLastSave({
          repo: body.repo,
          branch: body.branch,
          head: body.head,
        })
        if (!undone || undone.ok !== true) {
          return {
            ok: false, cwd,
            error: (undone && undone.error) || 'undo-failed',
            message: (undone && undone.plain) || '撤回失败。',
            plain: (undone && undone.plain) || '撤回失败。',
          }
        }
        hub.bump('undo-last-save')
        let fresh = null
        let refreshFailed = false
        try {
          fresh = await service.snapshot()
          if (!fresh || fresh.repo === false || fresh.error) refreshFailed = true
        } catch {
          refreshFailed = true
        }
        return {
          ok: true, cwd,
          undone: undone.undone,
          snapshot: refreshFailed ? null : fresh,
          version: hub.version(),
          // Git 已成功时绝不能再引导用户撤回一次；只提示重新加载历史。
          refreshFailed,
          warning: refreshFailed ? '已撤回，刷新历史失败' : null,
        }
      }
      case 'amendPreview': {
        // 只读预演：面板据此决定按哪种方式并入，宿主不提前改写任何状态。
        const out = await service.amendPreview({
          repo: body.repo,
          branch: body.branch,
          head: body.head,
          message: body.message,
        })
        if (out && out.ok === true) return { ...out, cwd }
        const plain = (out && out.plain) || '无法预演并入，请重新打开面板。'
        return {
          ok: false, cwd,
          error: (out && out.error) || 'amend-preview-failed',
          message: plain, plain,
        }
      }
      case 'amendLastSave': {
        // 必须核对抽屉展示过的候选树，不能用执行时新生成的预演替代。
        const out = await service.amendLastSave({
          repo: body.repo, branch: body.branch, head: body.head, message: body.message,
          token: body.token || '', riskConfirmed: body.riskConfirmed,
        })
        if (!out.ok) return { ...out, cwd, message: out.plain }
        hub.bump('amend-last-save')
        return {
          ok: true, cwd, amended: out.amended, snapshot: out.snapshot,
          version: hub.version(), recoveryId: out.recoveryId,
        }
      }
      case 'createTag': {
        const tag = await service.createTag(String(body.hash ?? ''), String(body.name ?? ''))
        hub.bump('tag')
        return { ok: !!tag.ok, cwd, tag }
      }
      case 'deleteTag': {
        const tag = await service.deleteTag(String(body.name ?? ''))
        hub.bump('untag')
        return { ok: !!tag.ok, cwd, tag }
      }
      case 'commitDetail': {
        const detail = await service.commitDetail(String(body.hash ?? ''))
        return { ok: true, cwd, detail }
      }
      case 'suggestMessage': {
        const snapshot = await service.snapshot()
        const suggestion = GMSG.generateCommitMessage(snapshot, await configFor(executor))
        return { ok: true, cwd, suggestion }
      }
      case 'nlIntent': {
        const text = String(body.text ?? '')
        const classified = GINTENT.classifyIntent(text)
        if (!classified) return { ok: true, cwd, classified: null, needsAI: true, complex: false, text }
        if (classified.action === 'delegateAI') {
          return { ok: true, cwd, classified: null, needsAI: true, complex: true, text }
        }
        const snapshot = await service.snapshot()
        const input = { ...body.input, ...classified.params }
        const plan = await GINTENT.buildActionPlan(executor, classified.action, input, snapshot)
        return {
          ok: true, cwd,
          classified,
          plan,
          danger: GINTENT.isDangerous(classified.action, input),
          tutor: GINTENT.GIT_TUTOR[classified.action] || null,
        }
      }
      case 'plan': {
        const actionKey = String(body.actionKey ?? '')
        const input = body.input && typeof body.input === 'object' ? body.input : {}
        const snapshot = await planningSnapshot(service, actionKey)
        const plan = await GINTENT.buildActionPlan(executor, actionKey, input, snapshot)
        return {
          ok: true, cwd, plan,
          needInput: !plan.ok,
          missing: plan.missing || [],
          danger: plan.danger || GINTENT.isDangerous(actionKey, input),
          tutor: GINTENT.GIT_TUTOR[actionKey] || null,
        }
      }
      case 'rollbackProgress':
        return { ok: true, progress: queue.progress?.get(body.progressId) || null }
      case 'execute': {
        const actionKey = String(body.actionKey ?? '')
        const input = body.input && typeof body.input === 'object' ? body.input : {}
        const confirmed = body.confirmed === true
        const snapshot = await planningSnapshot(service, actionKey)
        const plan = await GINTENT.buildActionPlan(executor, actionKey, input, snapshot)
        const rejected = checkTarget(body, plan, input)
        if (rejected) return { ...rejected, cwd, logs: [], snapshot }
        if (!plan.ok) {
          return {
            ok: false, cwd, needInput: true, missing: plan.missing || [],
            error: plan.error || 'bad-plan', plan,
          }
        }
        if (body.previewScripts !== undefined && ['restore', 'revert', 'discard', 'stash', 'rollbackSave'].includes(actionKey) &&
            JSON.stringify(body.previewScripts) !== JSON.stringify(plan.scripts)) {
          return { ok: false, cwd, result: { ok: false, error: '文件跟踪状态已变化，请重新确认。' }, logs: [], plan, snapshot }
        }
        const logs = []
        const { result, fresh } = await executeAndRefresh(entry, queue, body, plan, {
          confirmed, token: body.token, riskConfirmed: confirmed && body.riskConfirmed,
          onStep(step) { logs.push(step) },
        })
        return {
          ok: result.ok, cwd, result, logs, plan, snapshot: fresh,
          ...(result.code === 'save-risk' ? { error: result.code, message: result.error, token: result.token, warnings: result.warnings } : {}),
          needConfirm: result.needConfirm === true,
          danger: plan.danger || result.danger || null,
        }
      }
      case 'applyCommitProposal':
        return applyCommitProposal(entry, queue, body)
      case 'applyActionProposal': {
        const id = String(body.id || '')
        const proposal = findProposal(queue, id)
        if (!proposal || proposal.kind !== 'action') {
          return { ok: false, cwd, error: 'not-found', message: '这条提议已经不存在了。' }
        }
        const original = proposal.actionKey === 'stash' || GINTENT.STASH_ACTIONS.includes(proposal.actionKey)
          ? proposal.plan?.input : proposal.input
        const input = { ...original, ...body.input }
        const snapshot = await planningSnapshot(service, proposal.actionKey)
        const plan = await planFor(proposal.actionKey, input || {}, snapshot, executor)
        const rejected = checkTarget(body, plan, input, proposal)
        if (rejected) return { ...rejected, cwd, snapshot }
        if (!plan.ok) {
          return {
            ok: false, cwd, needInput: true, missing: plan.missing || [],
            error: plan.error || 'bad-plan', plan,
          }
        }
        if (proposal.plan?.scripts && ['restore', 'revert', 'discard'].includes(proposal.actionKey) &&
            JSON.stringify(proposal.plan.scripts) !== JSON.stringify(plan.scripts)) {
          return { ok: false, cwd, error: 'stale-plan', message: '文件跟踪状态已变化，请重新确认。' }
        }
        if ((plan.save || plan.commitTarget) && plan.token !== proposal.plan?.token) {
          return { ok: false, cwd, error: 'scope-changed', message: savePlan.stale().message }
        }
        const { result, fresh } = await executeAndRefresh(entry, queue, body, plan, {
          confirmed: true, token: body.token, riskConfirmed: body.riskConfirmed,
        }, proposal)
        if (result.code === 'save-risk') {
          return { ok: false, cwd, error: result.code, message: result.error, token: result.token, warnings: result.warnings }
        }
        return {
          ok: result.ok, cwd, plan, result, snapshot: fresh,
          needsConfig: result.needsConfig || null,
          needConfirm: result.needConfirm === true,
        }
      }
      case 'appendGitignore': {
        const raw = Array.isArray(body.patterns) ? body.patterns : []
        const wanted = []
        for (const item of raw) {
          const pattern = typeof item === 'string' ? item.trim() : ''
          if (validIgnorePattern(pattern) && !wanted.includes(pattern)) wanted.push(pattern)
        }
        if (wanted.length === 0) {
          return { ok: false, cwd, error: 'bad-patterns', message: '没有合法且可写入的 .gitignore 规则。' }
        }
        const file = path.join(cwd, '.gitignore')
        let existing = ''
        try {
          existing = fs.readFileSync(file, 'utf8')
        } catch {
          existing = ''
        }
        const lines = existing.split(/\r?\n/)
        const added = wanted.filter(pattern => !lines.includes(pattern))
        if (added.length > 0) {
          let next = existing
          if (next.length > 0 && !next.endsWith('\n')) next += '\n'
          next += added.join('\n') + '\n'
          const written = writeWorkspaceFile(file, next)
          if (!written.ok) return { ok: false, cwd, error: 'write', message: written.error }
        }
        hub.bump('execute')
        return { ok: true, cwd, patterns: wanted, added }
      }
      case 'dismissProposal': {
        const id = String(body.id || '')
        const removed = removeProposal(queue, id)
        return { ok: removed, cwd, id, proposals: queue.items }
      }
      case 'recoveries': {
        const list = await GINTENT.loadRecoveries(executor)
        return { ok: true, cwd, list, config: await configFor(executor) }
      }
      case 'recoveryDetail': {
        const id = String(body.id ?? '')
        const list = await GINTENT.loadRecoveries(executor)
        const recovery = list.find(x => x.id === id) || null
        if (!recovery) return { ok: false, cwd, error: '找不到这个恢复点（可能已被清理）' }
        const detail = await GINTENT.recoveryDetail(executor, recovery)
        return { ok: detail.ok, cwd, detail }
      }
      case 'restoreRecovery': {
        const id = String(body.id ?? '')
        let recovery
        if (body.agentTurn === true) {
          const snapshot = await service.snapshot()
          const { latestAgentRecovery } = await protection.state(entry, sessionId, snapshot)
          if (!latestAgentRecovery || latestAgentRecovery.id !== id) {
            return { ok: false, cwd, error: 'stale-agent-recovery', message: '无法确认本轮 AI 改动的起点，请刷新后检查保险箱。' }
          }
          recovery = latestAgentRecovery
        } else {
          recovery = (await GINTENT.loadRecoveries(executor)).find(x => x.id === id)
        }
        if (!recovery) return { ok: false, cwd, error: '找不到这个恢复点（可能已被清理）' }
        const applied = await GINTENT.applyRecovery(executor, recovery)
        if (applied.ok) protection.restored(entry)
        hub.bump('recovery')
        const fresh = await service.snapshot()
        return { ok: applied.ok, cwd, applied, snapshot: fresh }
      }
      case 'stashList': {
        const stashes = await service.stashList()
        return { ok: !stashes.error, cwd, stashes }
      }
      case 'stashDetail': {
        const detail = await service.stashDetail(String(body.ref ?? 'stash@{0}'), body.oid, body.subject, body.stashId)
        return { ok: !detail.error, cwd, detail }
      }
      case 'repoConfig': {
        const repoConfig = await service.repoConfig()
        return { ok: true, cwd, config: repoConfig }
      }
      case 'branchSwitchHint': {
        const hint = await service.branchSwitchHint(String(body.branchName ?? ''))
        return { ok: true, cwd, hint }
      }
      case 'initRepo': {
        // 允许在选中的目录里初始化：执行器换到那个目录，面板随之切过去。
        const wantDir = body && typeof body.dir === 'string' && body.dir.trim() ? path.resolve(body.dir.trim()) : ''
        if (wantDir && !isDir(wantDir)) {
          return { ok: false, cwd, error: 'missing', message: '目录不存在：' + wantDir }
        }
        const targetCwd = wantDir || cwd
        const targetEntry = wantDir ? entryFor(targetCwd) : entry
        const r = await GINTENT.initRepo(targetEntry.executor)
        if (r.ok && wantDir) {
          dirSelections.set(sessionId || '', targetCwd)
          lastSelectedDir = targetCwd
          options.turnStore?.setSelectedRepo?.(targetCwd)
          if (entryKey(cwd) !== entryKey(targetCwd)) {
            discardRequests(sessionId)
            entry.hub.bump('switch-repo')
          }
          targetEntry.hub.bump('init')
        } else if (r.ok) {
          lastSelectedDir = targetCwd
          options.turnStore?.setSelectedRepo?.(targetCwd)
          hub.bump('init')
        } else {
          hub.bump('init')
        }
        const fresh = await targetEntry.service.snapshot()
        const finalCwd = r.ok && wantDir ? targetCwd : cwd
        return {
          ok: r.ok, cwd: finalCwd, result: r, snapshot: fresh,
          version: targetEntry.hub.version(), config: await configFor(targetEntry.executor),
        }
      }
      default:
        throw new Error('未知操作：' + (action || '(空)'))
    }
  }

  return {
    handleApi,
    toolDefinition,
    setDefaultRoot,
    setAllowedRoots,
    getDefaultRoot,
    dispose: disposeEntries,
  }
}
