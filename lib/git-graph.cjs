'use strict'

/**
 * 版本时空树的纯函数布局引擎。
 *
 * 输入：提交列表（含 parents / refs）+ HEAD + 是否有未存档改动（WIP）+ 草稿箱。
 * 输出：可以直接喂给 <svg> 的行/列/曲线数据，不碰 DOM、不读文件、不调 git。
 *
 * 术语：
 *   lane —— 竖向的"世界线轨道"（0 号轨道固定留给主线 main/master 或当前分支）
 *   row  —— 一条存档（含顶部虚拟的"进行中"节点）
 *   edge —— 父子连线；同轨画直线，换轨画贝塞尔曲线
 */

const PALETTE_SIZE = 8
const DEFAULT_ROW_HEIGHT = 52
const DEFAULT_LANE_WIDTH = 18
/** 只有这几个常见的远端名才把 "a/b" 当作远程分支，避免把 feature/x 误判成远端。*/
const KNOWN_REMOTES = new Set(['origin', 'upstream', 'fork', 'remote', 'github', 'gitlab'])

/** 解析 git 的 %D 装饰串：`HEAD -> main, origin/main, tag: v1.0, main`。*/
function parseRefDecor(input) {
  if (Array.isArray(input)) return input.slice()
  const refs = []
  for (const raw of String(input == null ? '' : input).split(',')) {
    const s = raw.trim()
    if (!s) continue
    if (s.startsWith('HEAD -> ')) {
      refs.push({ name: s.slice(8), type: 'head', head: true })
      continue
    }
    if (s === 'HEAD') {
      refs.push({ name: 'HEAD', type: 'head', head: true })
      continue
    }
    if (s.startsWith('tag: ')) {
      refs.push({ name: s.slice(4).trim(), type: 'tag' })
      continue
    }
    const slash = s.indexOf('/')
    if (slash > 0 && KNOWN_REMOTES.has(s.slice(0, slash))) {
      refs.push({ name: s, type: 'remote' })
      continue
    }
    refs.push({ name: s, type: 'branch' })
  }
  return refs
}

function shortRefLabel(ref) {
  if (!ref) return ''
  if (ref.type === 'tag') return ref.name
  if (ref.type === 'remote') {
    const i = ref.name.indexOf('/')
    return i > 0 ? ref.name.slice(i + 1) : ref.name
  }
  return ref.name
}

/** 每个提交上最值得展示的一枚徽章：HEAD > 分支 > 远程 > 里程碑（Tag 反而更想露出来）。*/
function primaryRef(refs) {
  const list = Array.isArray(refs) ? refs : parseRefDecor(refs)
  return (
    list.find(r => r.type === 'tag') ||
    list.find(r => r.type === 'head') ||
    list.find(r => r.type === 'branch') ||
    list.find(r => r.type === 'remote') ||
    null
  )
}

function normalizeCommits(commits) {
  const list = []
  for (const c of commits || []) {
    if (!c || !c.hash) continue
    list.push({
      hash: String(c.hash),
      short: c.short ? String(c.short) : String(c.hash).slice(0, 7),
      parents: Array.isArray(c.parents) ? c.parents.filter(Boolean).map(String) : [],
      author: c.author || '',
      date: c.date || '',
      subject: c.subject || '',
      files: Number(c.files) || 0,
      adds: Number(c.adds) || 0,
      dels: Number(c.dels) || 0,
      refs: parseRefDecor(c.refs),
    })
  }
  return list
}

/**
 * 把提交列表排成泳道。
 *
 * 主线保护：先把 primaryTip 的第一父链标记成"主线"，这些提交永远落在 0 号轨道；
 * 其它提交分配轨道时跳过 0 号，于是 main 始终是最左边那条竖直主线。
 */
function assignLanes(list, opts) {
  const present = new Map()
  list.forEach((c, i) => present.set(c.hash, i))

  const primarySet = new Set()
  const primaryTip = opts.primaryTip && present.has(String(opts.primaryTip)) ? String(opts.primaryTip) : null
  if (primaryTip) {
    let cur = primaryTip
    const guard = new Set()
    while (cur && present.has(cur) && !guard.has(cur)) {
      guard.add(cur)
      primarySet.add(cur)
      const row = list[present.get(cur)]
      cur = row.parents[0] || null
    }
  }
  const reserveLane0 = primarySet.size > 0

  /** lanes[i] = { expect: hash|null } —— 该轨道下一条应该出现的提交 */
  const lanes = []
  const colors = []
  const laneOf = new Map()
  const colorOf = new Map()

  const freeLane = (allowZero) => {
    for (let i = 0; i < lanes.length; i++) {
      if ((!lanes[i] || !lanes[i].expect) && (allowZero || i > 0)) return i
    }
    return -1
  }

  for (const c of list) {
    const isPrimary = primarySet.has(c.hash)
    let lane = -1
    if (isPrimary && reserveLane0) {
      // 主线提交无论被多少条支线"期待"，都必须落回 0 号轨道
      lane = 0
    } else {
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i] && lanes[i].expect === c.hash) { lane = i; break }
      }
    }
    if (lane < 0) {
      lane = freeLane(!reserveLane0)
      while (lane < 0) {
        lanes.push({ expect: null })
        lane = freeLane(!reserveLane0)
        if (lane < 0) break
      }
    }
    if (lane < 0) lane = lanes.length
    if (!lanes[lane]) lanes[lane] = { expect: null }
    // 其它轨道若也在等这条提交（分叉后并回主线的情形），一并解约，避免轨道被永久占住
    for (let i = 0; i < lanes.length; i++) {
      if (i !== lane && lanes[i] && lanes[i].expect === c.hash) lanes[i].expect = null
    }
    if (colors[lane] == null) colors[lane] = isPrimary ? 0 : lane % PALETTE_SIZE
    laneOf.set(c.hash, lane)
    colorOf.set(c.hash, colors[lane])

    const visibleParents = c.parents.filter(p => present.has(p))
    const [first, ...rest] = visibleParents
    lanes[lane] = { expect: first || null }
    for (const p of rest) {
      if (lanes.some(l => l && l.expect === p)) continue
      let l2 = freeLane(true)
      while (l2 < 0) {
        lanes.push({ expect: null })
        l2 = freeLane(true)
        if (l2 < 0) break
      }
      if (l2 < 0) l2 = lanes.length
      lanes[l2] = { expect: p }
      if (colors[l2] == null) colors[l2] = l2 % PALETTE_SIZE
    }
  }

  // 结尾把已经不用的轨道收掉，避免右侧留一大片空白
  let last = -1
  for (const [, lane] of laneOf) last = Math.max(last, lane)
  return { laneOf, colorOf, laneCount: last + 1, primarySet }
}

/**
 * @param {object} input
 * @param {Array} input.commits    提交列表（拓扑序，新的在前）
 * @param {string} [input.head]    HEAD 的 hash
 * @param {boolean} [input.wip]    工作区是否有未存档改动
 * @param {Array} [input.stashes]  草稿箱（只用于顶部计数）
 * @param {string} [input.primaryBranch] 主线名（main/master/当前分支）
 * @param {string} [input.primaryTip]    主线 tip 的 hash
 * @param {number} [input.rowHeight]
 * @param {number} [input.laneWidth]
 */
function buildGraph(input) {
  const opts = input || {}
  const rowHeight = Number(opts.rowHeight) || DEFAULT_ROW_HEIGHT
  const laneWidth = Number(opts.laneWidth) || DEFAULT_LANE_WIDTH
  const list = normalizeCommits(opts.commits)
  const { laneOf, colorOf, laneCount, primarySet } = assignLanes(list, opts)
  const present = new Map()
  list.forEach((c, i) => present.set(c.hash, i))

  const headHash = opts.head && present.has(String(opts.head)) ? String(opts.head) : null
  const wip = !!opts.wip
  // 顶部 WIP 节点占一行，所有提交整体下移一行
  const offset = wip ? 1 : 0

  const rows = list.map((c, i) => ({
    kind: 'commit',
    index: i,
    hash: c.hash,
    short: c.short,
    subject: c.subject,
    author: c.author,
    date: c.date,
    refs: c.refs,
    badge: primaryRef(c.refs),
    files: c.files,
    adds: c.adds,
    dels: c.dels,
    parents: c.parents,
    isMerge: c.parents.length > 1,
    isHead: c.hash === headHash,
    isPrimary: primarySet.has(c.hash),
    lane: laneOf.get(c.hash),
    colorIndex: colorOf.get(c.hash),
    y: (i + offset) * rowHeight,
    cy: (i + offset) * rowHeight + rowHeight / 2,
  }))

  const rowOf = new Map(rows.map(r => [r.hash, r]))
  const edges = []
  for (const row of rows) {
    for (const p of row.parents) {
      const parent = rowOf.get(p)
      if (!parent) continue
      const x1 = row.lane * laneWidth + laneWidth / 2
      const x2 = parent.lane * laneWidth + laneWidth / 2
      edges.push({
        from: row.hash,
        to: parent.hash,
        fromLane: row.lane,
        toLane: parent.lane,
        x1, y1: row.cy, x2, y2: parent.cy,
        colorIndex: row.isMerge && row.parents.indexOf(p) > 0 ? parent.colorIndex : row.colorIndex,
        kind: row.isMerge && row.parents.indexOf(p) > 0 ? 'merge' : 'normal',
        path: edgePath(x1, row.cy, x2, parent.cy),
      })
    }
  }

  let wipRow = null
  if (wip) {
    const headRow = headHash ? rowOf.get(headHash) : null
    const lane = headRow ? headRow.lane : 0
    wipRow = {
      kind: 'wip',
      index: -1,
      hash: '__wip__',
      short: 'WIP',
      subject: '',
      lane,
      colorIndex: headRow ? headRow.colorIndex : 0,
      y: 0,
      cy: rowHeight / 2,
      changed: Number(opts.changed) || 0,
      stashCount: (opts.stashes || []).length,
    }
    if (headRow) {
      const x = lane * laneWidth + laneWidth / 2
      edges.push({
        from: '__wip__',
        to: headRow.hash,
        fromLane: lane,
        toLane: lane,
        x1: x, y1: wipRow.cy, x2: x, y2: headRow.cy,
        colorIndex: wipRow.colorIndex,
        kind: 'wip',
        path: edgePath(x, wipRow.cy, x, headRow.cy),
      })
    }
    rows.unshift(wipRow)
  }

  const totalRows = rows.length
  return {
    rows,
    edges,
    wip: wipRow,
    headHash,
    laneCount: Math.max(1, wipRow ? Math.max(laneCount, wipRow.lane + 1) : laneCount),
    rowHeight,
    laneWidth,
    width: Math.max(1, wipRow ? Math.max(laneCount, wipRow.lane + 1) : laneCount) * laneWidth,
    height: totalRows * rowHeight,
    primaryBranch: opts.primaryBranch || null,
    empty: list.length === 0 && !wip,
  }
}

/** 正交圆角折线：同轨直线，换轨两段贝塞尔（地铁图观感）。*/
function edgePath(x1, y1, x2, y2) {
  const dy = y2 - y1
  if (Math.abs(x2 - x1) < 0.5) return `M${x1} ${y1}L${x1} ${y2}`
  const bend = Math.min(Math.abs(dy) / 2, 22)
  return (
    `M${x1} ${y1}` +
    `C${x1} ${y1 + bend},${x2} ${y2 - bend},${x2} ${y2}`
  )
}

/** 迷你活跃度：把提交按天分桶（最近 days 天，最后一个是今天）。*/
function heatBuckets(commits, days, nowMs) {
  const n = Math.max(1, Math.min(90, Math.floor(Number(days) || 21)))
  const now = Number(nowMs) || Date.now()
  const dayMs = 86400000
  const base = new Date(now)
  base.setHours(0, 0, 0, 0)
  const buckets = new Array(n).fill(0)
  for (const c of commits || []) {
    const t = Date.parse(c && c.date ? c.date : '')
    if (!Number.isFinite(t)) continue
    const d = new Date(t)
    d.setHours(0, 0, 0, 0)
    const diff = Math.round((base.getTime() - d.getTime()) / dayMs)
    const idx = n - 1 - diff
    if (idx >= 0 && idx < n) buckets[idx] += 1
  }
  return buckets
}

module.exports = {
  buildGraph,
  assignLanes,
  parseRefDecor,
  primaryRef,
  shortRefLabel,
  edgePath,
  heatBuckets,
  PALETTE_SIZE,
}
