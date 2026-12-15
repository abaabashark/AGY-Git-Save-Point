'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// Git Save Point · 仓库读取编排 (repository.cjs)
//
// 组合 git-exec（执行）+ git-model（解析）为一个对 UI 友好的只读快照：
//   read()      → 完整状态快照（是否仓库/分支/HEAD/状态条目/目录树/行统计/汇总）
//   expandDir() → 懒加载展开折叠目录（未跟踪目录 / 忽略目录 / 普通目录）
//
// 性能约定（用户批准）：read() 只做 O(1) 次 git 调用 + 未跟踪【文件】的行数
// 采样（64KB 上限）；未跟踪/忽略目录的内部内容一律推迟到 expandDir。
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const { createGitExecutor } = require('./git-exec.cjs')
const { gitDirPath } = require('./storage-names.cjs')
const {
  parseStatusZ, parseNumstatZ, parseLog, parseBranches, parseAheadBehind, buildTree,
} = require('./git-model.cjs')
const { literal } = require('./write-guard.cjs')

// 未跟踪文件行数采样上限（字节）：超出按截断内容计数，二进制跳过。
const UNTRACKED_SAMPLE_CAP = 64 * 1024
const BINARY_SNIFF = 8 * 1024

const LOG_FORMAT = '%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%b%x1e'
const BRANCH_FORMAT = '%(refname:short)%00%(HEAD)%00%(objectname:short)%00%(committerdate:iso8601)%00%(subject)'

/** 读取未跟踪文本文件的行数（截断采样；二进制 → {binary:true}）。 */
function countUntrackedLines(absPath) {
  return new Promise(resolve => {
    fs.open(absPath, 'r', (err, fd) => {
      if (err) { resolve(null); return }
      const buf = Buffer.alloc(UNTRACKED_SAMPLE_CAP)
      fs.read(fd, buf, 0, buf.length, 0, (err2, bytesRead) => {
        fs.close(fd, () => {})
        if (err2) { resolve(null); return }
        const sample = buf.subarray(0, bytesRead)
        const sniffLen = Math.min(bytesRead, BINARY_SNIFF)
        if (sample.subarray(0, sniffLen).includes(0)) {
          resolve({ binary: true, adds: 0 })
          return
        }
        // 统计换行数；结尾无换行符的残行按 1 行计
        let lines = 0
        for (let i = 0; i < bytesRead; i++) if (sample[i] === 0x0a) lines++
        if (bytesRead > 0 && sample[bytesRead - 1] !== 0x0a) lines++
        resolve({ adds: bytesRead >= UNTRACKED_SAMPLE_CAP ? lines + 1 : lines, sampled: bytesRead < UNTRACKED_SAMPLE_CAP })
      })
    })
  })
}

function fileExistsSafe(filePath) {
  try { return fs.existsSync(filePath) } catch { return false }
}

/**
 * 仓库是否停在某个「未完成操作」里。
 * 只看标记文件：MERGE_HEAD / REBASE_HEAD（rebase-merge|rebase-apply）/ CHERRY_PICK_HEAD。
 * 返回 mode 或 null；调用方再用 symbolic-ref 区分 attached / detached。
 */
async function inProgressMode(ex) {
  const gitDir = await gitDirPath(ex)
  if (!gitDir) return null
  if (fileExistsSafe(gitDir + '/MERGE_HEAD')) return 'merging'
  if (fileExistsSafe(gitDir + '/REBASE_HEAD') ||
      fileExistsSafe(gitDir + '/rebase-merge') ||
      fileExistsSafe(gitDir + '/rebase-apply')) return 'rebasing'
  if (fileExistsSafe(gitDir + '/CHERRY_PICK_HEAD')) return 'cherry-picking'
  return null
}

/** 工厂：spawn 可注入（测试/宿主），cwd 为默认仓库根。 */
function createRepository({ spawn, cwd, executor } = {}) {
  const ex = executor || createGitExecutor({ spawn, cwd })
  // 缺少关键查询结果时不能把用户的仓库显示为空或干净。
  function checked(result) {
    if (!result.ok) throw result.error
    return result.stdout
  }

  /** 是否在 git 仓库内（任何一层祖先）。 */
  async function isRepo(opts = {}) {
    const res = await ex.runSafe(['rev-parse', '--is-inside-work-tree'], opts)
    if (!res.ok && res.error?.kind === 'not-a-repo') return false
    return checked(res).trim() === 'true'
  }

  /** 单文件 Diff 只需路径状态。保留完整的 status 以识别跨目录重命名。 */
  async function read({ file } = {}) {
    if (!(await isRepo())) return { repo: false, notRepo: true }
    const [rootRes, statusRes, lsRes] = await Promise.all([
      ex.runSafe(['rev-parse', '--show-toplevel']),
      ex.runSafe(['status', '--porcelain=v1', '-z', '--ignored', '--renames']),
      ex.runSafe(['ls-files', '-z', ...(file ? ['--', file] : [])], { env: literal }),
    ])
    const root = checked(rootRes).replace(/\r?\n$/, '')
    const { entries } = parseStatusZ(checked(statusRes))
    const tracked = checked(lsRes).split('\0').filter(Boolean)
    if (file) return { repo: true, root, entries, tracked }

    // 独立的只读命令分批并行，symbolic-ref 同时覆盖首次提交和游离 HEAD。
    const [sym, headLog, midway, refRes] = await Promise.all([
      ex.runSafe(['symbolic-ref', '-q', 'HEAD']),
      ex.runSafe(['log', '-1', '--pretty=format:' + LOG_FORMAT]),
      inProgressMode(ex),
      ex.runSafe(['for-each-ref', 'refs/heads', '--format=' + BRANCH_FORMAT]),
    ])
    const detached = !sym.ok && sym.error?.code === 1
    const branch = detached ? null : checked(sym).trim().replace(/^refs\/heads\//, '')
    let branches = parseBranches(checked(refRes))
    if (!headLog.ok && (detached || branches.some(b => b.current))) throw headLog.error
    const head = headLog.ok ? (parseLog(headLog.stdout)[0] || null) : null
    const emptyRepo = head == null
    const headState = { mode: midway || (detached ? 'detached' : 'attached') }

    // 5) 行统计：暂存 + 未暂存 numstat，未跟踪文件采样计数
    const stats = { byPath: Object.create(null), adds: 0, dels: 0 }
    const collect = rows => {
      for (const r of rows) {
        if (r.binary) { stats.byPath[r.path] = { binary: true, adds: 0, dels: 0 }; continue }
        const cur = stats.byPath[r.path] || { adds: 0, dels: 0 }
        cur.adds += r.adds || 0
        cur.dels += r.dels || 0
        stats.byPath[r.path] = cur
      }
    }
    const [cached, worktree, abRes, remoteRes] = await Promise.all([
      ex.runSafe(['diff', '--cached', '-M', '--numstat', '-z']),
      // 清理中断后面板刷新也要保持真实索引原样。diff 默认可能将 stat 缓存写回。
      ex.runSafe(['-c', 'diff.autoRefreshIndex=false', 'diff', '-M', '--numstat', '-z']),
      ex.runSafe(['rev-list', '--left-right', '--count', '@{upstream}...HEAD']),
      ex.runSafe(['remote', '-v']),
    ])
    collect(parseNumstatZ(checked(cached)))
    collect(parseNumstatZ(checked(worktree)))

    const untrackedFiles = entries.filter(e => e.untracked && !e.dir)
    for (const e of untrackedFiles) {
      const abs = root ? root + '/' + e.path : e.path
      const counted = await countUntrackedLines(abs) // eslint-disable-line no-await-in-loop
      if (!counted) continue // 读取失败（刚被删等）→ 跳过
      const before = stats.byPath[e.path]
      stats.byPath[e.path] = { adds: counted.adds, dels: before?.dels || 0, binary: !!(counted.binary || before?.binary) }
    }
    for (const v of Object.values(stats.byPath)) {
      stats.adds += v.adds || 0
      stats.dels += v.dels || 0
    }

    // 6) 分支列表（空仓库为空 → 合成当前分支占位）
    if (branches.length === 0 && branch && !detached) {
      branches = [{ name: branch, current: true, hash: '', date: '', subject: '' }]
    }

    // 7) ahead/behind（无 upstream → null）
    const aheadBehind = abRes.ok ? parseAheadBehind(abRes.stdout) : null

    // 7.5) 远程列表（绑定远程仓库的表单用它决定 add 还是 set-url）
    const remotes = []
    if (checked(remoteRes)) {
      for (const line of String(remoteRes.stdout || '').split('\n')) {
        const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line.trim())
        if (m && m[3] === 'fetch') remotes.push({ name: m[1], url: m[2] })
      }
    }

    // 8) 汇总 + 目录树
    const summary = {
      changed: entries.filter(e => !e.ignored).length,
      staged: entries.filter(e => e.staged && !e.ignored).length,
      unstaged: entries.filter(e => e.unstaged && !e.ignored).length,
      untracked: entries.filter(e => e.untracked).length,
      untrackedDirs: entries.filter(e => e.untracked && e.dir).length,
      conflicts: entries.filter(e => e.state === 'conflict').length,
      ignored: entries.filter(e => e.ignored).length,
      files: entries.filter(e => !e.dir && !e.ignored).length,
    }
    // stats 一并下发给树模型：TreeRow 直接读 node.stats 显示 +adds / -dels。
    const tree = buildTree(entries, tracked, { stats })

    return {
      repo: true,
      notRepo: false,
      root,
      branch,
      detached,
      headState,
      head,
      emptyRepo,
      branches,
      aheadBehind,
      remotes,
      entries,
      tracked,
      stats,
      summary,
      tree,
      timestamp: Date.now(),
    }
  }

  /**
   * 懒加载展开折叠目录。
   * 忽略目录 → ls-files 枚举；其余 → status -uall（未跟踪内容逐文件展开）+
   * ls-files（干净跟踪文件兜底）。返回 { files: [{path,state,…}] }。
   */
  async function expandDir(dirPath) {
    if (!(await isRepo())) return { files: [] }
    const clean = dirPath.replace(/\/+$/, '')

    // 目录本身被忽略？check-ignore 精确判定，不靠输出猜
    // check-ignore 只接收路径，不支持 literal pathspec 魔法。./ 避免前导冒号被解释。
    const ig = await ex.runSafe(['check-ignore', '-q', '--', './' + clean])
    if (ig.ok) {
      // 忽略目录：ls-files --others --ignored --exclude-standard（探测实证可用）
      const igRes = await ex.runSafe(
        ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', clean], { env: literal })
      const seen = new Set()
      const files = []
      if (checked(igRes)) {
        for (const p of igRes.stdout.split('\0')) {
          if (!p || seen.has(p)) continue
          seen.add(p)
          files.push({
            path: p,
            state: 'ignored',
            ignored: true,
            untracked: false,
            staged: false,
            unstaged: false,
          })
        }
      }
      files.sort((a, b) => (a.path < b.path ? -1 : 1))
      return { files }
    }

    // 普通目录：status -uall 逐文件 + ls-files 干净文件
    if (ig.error?.code !== 1) throw ig.error
    const [stRes, lsRes] = await Promise.all([
      ex.runSafe(['status', '--porcelain=v1', '-z', '-uall', '--renames', '--', clean], { env: literal }),
      ex.runSafe(['ls-files', '-z', '--', clean], { env: literal }),
    ])
    const { entries: st } = parseStatusZ(checked(stRes))
    const tracked = checked(lsRes).split('\0').filter(Boolean)

    const byPath = new Map()
    for (const e of st) {
      if (e.ignored) continue // 展开普通目录时忽略项仍在折叠列表里
      byPath.set(e.path, {
        path: e.path,
        state: e.state,
        staged: e.staged,
        unstaged: e.unstaged,
        untracked: e.untracked,
        ignored: false,
        dir: e.dir,
        renameFrom: e.renameFrom || undefined,
      })
    }
    for (const p of tracked) {
      if (!byPath.has(p)) {
        byPath.set(p, { path: p, state: 'clean', staged: false, unstaged: false, untracked: false, ignored: false })
      }
    }
    const files = [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : 1))
    return { files }
  }

  return { read, expandDir, isRepo }
}

module.exports = { createRepository, inProgressMode }
