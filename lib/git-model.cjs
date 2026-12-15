'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// Git Save Point · 解析与建模 (git-model.cjs) —— 纯函数层
//
// 职责：把 git-exec 拿到的原始输出解析为结构化数据，并构建 UI 可用的目录树。
// 全部为纯函数：不 spawn、不 fs、不计时。输入格式全部经 _work/probe-git.js
// 在 git 2.56.1 上实测确认（-z 模式重命名新路径在前、旧路径在后）。
// ─────────────────────────────────────────────────────────────────────────────

// porcelain v1 -z 的冲突状态组合
const CONFLICT_XY = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

/** status --porcelain=v1 -z 输出 → 状态条目数组。*/
function parseStatusZ(out) {
  const text = String(out == null ? '' : out)
  const tokens = text.split('\0')
  const entries = []
  const deleted = new Map()
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.length < 4) continue
    const x = tok[0]
    const y = tok[1]
    let path = tok.slice(3)
    let renameFrom = null
    // 重命名/复制：-z 模式下紧随的下一个 NUL 项是旧路径
    if ((x === 'R' || x === 'C' || y === 'R' || y === 'C') && i + 1 < tokens.length) {
      renameFrom = tokens[i + 1]
      i++
    }
    let dir = false
    if (path.endsWith('/')) { path = path.slice(0, -1); dir = true }
    const untracked = x === '?'
    const ignored = x === '!'
    const conflict = !untracked && !ignored && CONFLICT_XY.has(x + y)
    // Git 先列暂存删除，再以 ?? 列出同名的新文件。界面按路径只有
    // 一行，仍须保留两侧独立的状态与内容。
    if (untracked && !dir && deleted.has(path)) {
      Object.assign(deleted.get(path), { y, unstaged: true, untracked: true })
      continue
    }
    const entry = {
      path,
      x,
      y,
      dir,
      untracked,
      ignored,
      staged: !untracked && !ignored && !conflict && x !== ' ',
      unstaged: !untracked && !ignored && !conflict && y !== ' ',
      renameFrom,
      state: deriveState(x, y, untracked, ignored),
    }
    entries.push(entry)
    if (x === 'D' && !conflict) deleted.set(path, entry)
  }
  return { entries }
}

function deriveState(x, y, untracked, ignored) {
  if (untracked) return 'untracked'
  if (ignored) return 'ignored'
  if (CONFLICT_XY.has(x + y)) return 'conflict'
  if (x === 'R' || y === 'R' || x === 'C' || y === 'C') return 'renamed'
  if (x === 'A') return 'added'
  if (x === 'D' || y === 'D') return 'deleted'
  if (x === 'M' || y === 'M') return 'modified'
  return 'changed'
}

// --numstat -z 以空的路径字段标记重命名/复制，之后依次为旧名、新名。
// 路径可以包含制表符、换行和字面量 " => "，不能解析面向人的压缩显示名。
function parseNumstatZ(out) {
  const fields = String(out || '').split('\0')
  const rows = []
  for (let i = 0; i < fields.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(fields[i])
    if (!m) continue
    const renameFrom = m[3] ? null : fields[++i]
    const path = m[3] || fields[++i]
    if (!path) continue
    const row = m[1] === '-'
      ? { path, adds: null, dels: null, binary: true }
      : { path, adds: Number(m[1]), dels: Number(m[2]) }
    if (renameFrom) row.renameFrom = renameFrom
    rows.push(row)
  }
  return rows
}

/** --name-status -z 的 R/C 记录也使用旧名在前，顺序与 status -z 相反。 */
function parseNameStatusZ(out) {
  const fields = String(out || '').split('\0')
  const states = new Map()
  for (let i = 0; i < fields.length && fields[i]; i++) {
    const code = fields[i][0]
    const row = { code }
    if (code === 'R' || code === 'C') row.renameFrom = fields[++i]
    const path = fields[++i]
    if (path) states.set(path, row)
  }
  return states
}

/** 兼容旧的非 -z 文本输入；从 Git 读取文件名一律使用 parseNumstatZ。 */
function parseNumstat(out) {
  const rows = []
  const text = String(out == null ? '' : out)
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
    if (!m) continue
    const binary = m[1] === '-'
    let adds = binary ? null : Number(m[1])
    let dels = m[2] === '-' ? null : Number(m[2])
    let path = m[3]
    let renameFrom = null
    if (path.includes('=>')) {
      // "old => new" 或 "prefix/{old => new}suffix"
      const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(path)
      if (brace) {
        renameFrom = brace[1] + brace[2] + brace[4]
        path = brace[1] + brace[3] + brace[4]
      } else {
        const arrow = /^(.*?) => (.*)$/.exec(path)
        if (arrow) { renameFrom = arrow[1].trim(); path = arrow[2].trim() }
      }
    }
    const row = binary
      ? { adds: null, dels: null, path, binary: true }
      : { adds, dels, path }
    if (renameFrom) row.renameFrom = renameFrom
    rows.push(row)
  }
  return rows
}

/** log --pretty=format:%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%b%x1e → 提交列表 */
function parseLog(out) {
  const text = String(out == null ? '' : out)
  const commits = []
  for (const rec of text.split('\x1e')) {
    const f = rec.split('\x1f')
    if (f.length < 5 || !f[0]) continue
    commits.push({
      hash: f[0],
      short: f[1],
      author: f[2],
      date: f[3],
      subject: f[4] || '',
      body: f[5] || '',
    })
  }
  return commits
}

/** 解析 --shortstat 的汇总行：` 3 files changed, 12 insertions(+), 4 deletions(-)` */
function parseShortstat(text) {
  const m = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(String(text || ''))
  if (!m) return { files: 0, adds: 0, dels: 0 }
  return { files: Number(m[1]) || 0, adds: Number(m[2]) || 0, dels: Number(m[3]) || 0 }
}

/**
 * 版本树用的 log 解析：比 parseLog 多出 parents/%D/短统计。
 * 每个提交以 \x1e 开头，字段用 \x1f 分隔，提交正文之后可跟一行 --shortstat。
 */
function parseLogGraph(out) {
  const text = String(out == null ? '' : out)
  const commits = []
  for (const rec of text.split('\x1e')) {
    if (!rec.trim()) continue
    const nl = rec.indexOf('\n')
    const head = nl >= 0 ? rec.slice(0, nl) : rec
    const tail = nl >= 0 ? rec.slice(nl + 1) : ''
    const f = head.split('\x1f')
    if (f.length < 7 || !f[0]) continue
    const stat = parseShortstat(tail)
    commits.push({
      hash: f[0],
      short: f[1] || f[0].slice(0, 7),
      parents: f[2] ? f[2].trim().split(' ').filter(Boolean) : [],
      author: f[3] || '',
      date: f[4] || '',
      decor: f[5] || '',
      subject: (f[6] || '').trim(),
      files: stat.files,
      adds: stat.adds,
      dels: stat.dels,
    })
  }
  return commits
}

/** for-each-ref refs/heads --format=%(refname:short)%00%(HEAD)%00… → 分支列表 */
function parseBranches(out) {
  const text = String(out == null ? '' : out)
  const branches = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const f = line.split('\0')
    if (!f[0]) continue
    branches.push({
      name: f[0],
      current: f[1] === '*',
      hash: f[2] || '',
      date: f[3] || '',
      subject: f[4] || '',
    })
  }
  return branches
}

/** rev-list --left-right --count upstream...HEAD → { ahead, behind } */
function parseAheadBehind(out) {
  const m = /^(\d+)\t(\d+)\s*$/.exec(String(out == null ? '' : out))
  if (!m) return null
  return { behind: Number(m[1]), ahead: Number(m[2]) }
}

// ── 目录树构建 ─────────────────────────────────────────────────────────────────

/** 默认懒加载/裁剪目录：不枚举内部，防止大仓库卡顿（用户已批准）。*/
const DEFAULT_LAZY_DIRS = [
  'node_modules', '.git', 'dist', 'build', 'out', '.venv', 'venv', '__pycache__',
  '.next', '.nuxt', '.turbo', 'target', 'vendor', 'Pods', '.gradle', '.idea',
]

function makeNode(type, name, path) {
  const node = {
    type, name, path,
    state: type === 'file' ? 'clean' : null,
    staged: false,
    unstaged: false,
    untracked: false,
    ignored: false,
    dir: type === 'dir',
    stats: { adds: 0, dels: 0 },
  }
  if (type === 'dir') {
    node.collapsed = false
    node.fileCount = 0
    node.children = []
    node.summary = { changed: 0, files: 0 }
  }
  return node
}

/** 路径的任一段是否为 .git —— .git 内部永不进入目录树。*/
function hasGitSegment(path) {
  return path === '.git' || path.split('/').includes('.git')
}

/**
 * 构建完整工作树（含 clean 跟踪文件骨架 + 状态覆盖）。
 * @param entries  parseStatusZ 的状态条目
 * @param tracked  ls-files 输出的跟踪路径列表
 * @param opts.lazyDirs  额外的懒加载目录名（默认表之外）
 * @param opts.stats     repository.read().stats（含 byPath），用于把每个文件的
 *                       +adds / -dels 挂到节点上（目录节点为子树求和）
 */
function buildTree(entries, tracked, opts = {}) {
  const lazy = new Set([...DEFAULT_LAZY_DIRS, ...(opts.lazyDirs || [])])
  const byPath = (opts.stats && opts.stats.byPath) || {}
  const root = makeNode('dir', '', '')
  const dirIndex = new Map([['', root]])

  /** 报告状态变化：把 changed/staged/unstaged 汇总冒泡到每个祖先目录与根。*/
  function bubble(parentPath, e) {
    let p = parentPath
    while (p) {
      const node = dirIndex.get(p)
      if (node) {
        node.summary.changed += 1
        if (e.staged) node.staged = true
        if (e.unstaged) node.unstaged = true
      }
      p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
    }
    root.summary.changed += 1
    if (e.staged) root.staged = true
    if (e.unstaged) root.unstaged = true
  }

  /** 取得（或沿路径创建）目录节点；返回该目录 node。*/
  function ensureDir(dirPath) {
    if (dirPath === '') return root
    let node = dirIndex.get(dirPath)
    if (node) return node
    const segs = dirPath.split('/')
    let parent = root
    let acc = ''
    for (const seg of segs) {
      acc = acc ? acc + '/' + seg : seg
      let next = parent.children.find(c => c.type === 'dir' && c.name === seg)
      if (!next) {
        next = makeNode('dir', seg, acc)
        parent.children.push(next)
      }
      dirIndex.set(acc, next)
      parent = next
    }
    return parent
  }

  function ensureFile(dirPath, fileName, fullPath) {
    const parent = ensureDir(dirPath)
    let file = parent.children.find(c => c.type === 'file' && c.name === fileName)
    if (!file) {
      file = makeNode('file', fileName, fullPath)
      parent.children.push(file)
    }
    return file
  }

  /** 未跟踪/忽略目录条目：不枚举内部，折叠成一个节点。*/
  function collapsedDir(dirPath) {
    const segs = dirPath.split('/')
    const node = ensureDir(dirPath)
    node.collapsed = true
    node.fileCount = Math.max(node.fileCount, 0)
    return node
  }

  // 1) 跟踪文件骨架（state 默认 clean，状态条目随后覆盖）。
  //    路径穿过懒加载目录 → 折叠并只记 fileCount（防大仓库全量展开）。
  for (const p of tracked || []) {
    if (!p || hasGitSegment(p)) continue
    const segs = p.split('/')
    let parentPath = ''
    let pruned = false
    for (let i = 0; i < segs.length - 1; i++) {
      const seg = segs[i]
      if (lazy.has(seg)) {
        const node = ensureDir(parentPath ? parentPath + '/' + seg : seg)
        node.collapsed = true
        node.fileCount += 1
        pruned = true
        break
      }
      parentPath = parentPath ? parentPath + '/' + seg : seg
      ensureDir(parentPath)
    }
    if (pruned) continue
    ensureFile(parentPath, segs[segs.length - 1], p)
  }

  // 2) 状态条目覆盖：补充节点，并向上汇总目录状态。
  for (const e of entries || []) {
    if (!e.path || hasGitSegment(e.path)) continue
    if (e.dir) {
      const node = collapsedDir(e.path)
      node.state = e.state
      node.untracked = !!e.untracked
      node.ignored = !!e.ignored
      node.staged = !!e.staged
      node.unstaged = !!e.unstaged
      if (!e.ignored) bubble(e.path.split('/').slice(0, -1).join('/'), e)
      continue
    }
    const segs = e.path.split('/')
    const file = ensureFile(segs.slice(0, -1).join('/'), segs[segs.length - 1], e.path)
    file.state = e.state
    file.staged = e.staged
    file.unstaged = e.unstaged
    file.untracked = e.untracked
    file.ignored = e.ignored
    if (e.renameFrom) file.renameFrom = e.renameFrom
    const st = byPath[e.path]
    if (st) file.stats = { adds: st.adds || 0, dels: st.dels || 0 }
    if (!e.ignored) bubble(segs.slice(0, -1).join('/'), e)
  }

  // 3) 排序（目录在前、文件在后，同级按名称）+ 目录 stats 求和 + 根汇总。
  sortChildren(root)
  accumulateStats(root, byPath)
  root.summary.files = countFiles(root)
  root.summary.changed = (entries || []).filter(e => !e.ignored).length
  root.summary.ignored = (entries || []).filter(e => e.ignored).length
  return root
}

function sortChildren(node) {
  if (!node.children) return
  node.children.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
  for (const c of node.children) sortChildren(c)
}

/** 目录节点 stats = 子树里所有文件 stats 之和；懒加载目录按路径前缀求和。*/
function accumulateStats(node, byPath) {
  if (!node || node.type === 'file') return node && node.stats ? node.stats : { adds: 0, dels: 0 }
  const sum = { adds: 0, dels: 0 }
  if (node.collapsed) {
    const prefix = node.path ? node.path + '/' : ''
    for (const p of Object.keys(byPath || {})) {
      if (p.startsWith(prefix)) {
        sum.adds += byPath[p].adds || 0
        sum.dels += byPath[p].dels || 0
      }
    }
  } else {
    for (const c of node.children || []) {
      const s2 = accumulateStats(c, byPath)
      sum.adds += s2.adds
      sum.dels += s2.dels
    }
  }
  node.stats = sum
  return sum
}

function countFiles(node) {
  if (node.type === 'file') return 1
  if (node.collapsed) return node.fileCount || 0
  return (node.children || []).reduce((s, c) => s + countFiles(c), 0)
}

module.exports = {
  parseStatusZ,
  parseNumstat,
  parseNumstatZ,
  parseNameStatusZ,
  parseLog,
  parseLogGraph,
  parseShortstat,
  parseBranches,
  parseAheadBehind,
  buildTree,
  accumulateStats,
  DEFAULT_LAZY_DIRS,
}
