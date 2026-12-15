'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// Git Save Point · 冲突解析层 (conflict.cjs)
//
// 纯函数：识别合并冲突标记块，并把用户的选择结构化写回文本。
// 不碰文件系统、不碰 git —— 便于单测，也便于在宿主里到处复用。
//
// 支持两种常见形态：
//   1) 两段式
//        <<<<<<< HEAD
//        ours
//        =======
//        theirs
//        >>>>>>> feature
//   2) diff3 / merge.conflictStyle=diff3 三段式
//        <<<<<<< HEAD
//        ours
//        ||||||| merged common ancestors
//        base
//        =======
//        theirs
//        >>>>>>> feature
// ─────────────────────────────────────────────────────────────────────────────

const { createHash } = require('node:crypto')

const MARKERS = {
  ours: /^<{7}(?:\s(.*))?$/,
  base: /^\|{7}(?:\s(.*))?$/,
  sep: /^={7}\s*$/,
  theirs: /^>{7}(?:\s(.*))?$/,
}

const CHOICES = ['ours', 'theirs', 'both', 'base', 'custom']

/**
 * 解析文本中的全部冲突块。
 * 行号为 1 起始（与编辑器一致），`body` 行数组保留原文（不含标记行）。
 */
function parseConflicts(text) {
  const lines = String(text == null ? '' : text).split('\n')
  const blocks = []
  let cur = null

  function finish(endLine, unclosed = false) {
    const raw = lines.slice(cur.startLine - 1, endLine).join('\n') + (endLine < lines.length ? '\n' : '')
    cur.blockKey = createHash('sha256').update(raw).digest('hex')
    cur.endLine = endLine
    cur.kind = cur.base ? 'diff3' : 'two-way'
    if (unclosed) cur.unclosed = true
    cur.oursText = cur.ours.join('\n')
    cur.theirsText = cur.theirs.join('\n')
    cur.baseText = cur.base ? cur.base.join('\n') : ''
    cur.lines = cur.endLine - cur.startLine + 1
    blocks.push(cur)
    cur = null
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].replace(/\r$/, '')
    const m = MARKERS.ours.exec(line)
    if (m) {
      // 不能用下一块的结束标记闭合上一块，否则两块之间的正文也会被替换。
      if (cur) finish(i, true)
      cur = {
        id: blocks.length,
        index: blocks.length,
        startLine: i + 1,
        endLine: 0,
        oursLabel: (m[1] || '').trim(),
        baseLabel: '',
        theirsLabel: '',
        ours: [],
        base: null,
        theirs: [],
        state: 'ours',
      }
      continue
    }
    if (!cur) continue
    if (cur.state === 'ours') {
      const mb = MARKERS.base.exec(line)
      if (mb) {
        cur.state = 'base'
        cur.base = []
        cur.baseLabel = (mb[1] || '').trim()
        continue
      }
      if (MARKERS.sep.test(line)) {
        cur.state = 'theirs'
        continue
      }
      cur.ours.push(line)
      continue
    }
    if (cur.state === 'base') {
      if (MARKERS.sep.test(line)) {
        cur.state = 'theirs'
        continue
      }
      cur.base.push(line)
      continue
    }
    const mt = MARKERS.theirs.exec(line)
    if (mt) {
      cur.theirsLabel = (mt[1] || '').trim()
      finish(i + 1)
      continue
    }
    cur.theirs.push(line)
  }

  // 未闭合的块也报出来（文件被截断/手写错误时很有用）。
  if (cur) finish(lines.length, true)

  return { count: blocks.length, blocks, hasConflict: blocks.length > 0 }
}

function unclosedError(parsed) {
  const block = parsed.blocks.find(b => b.unclosed)
  return block && { reason: 'unclosed', blockId: block.id, startLine: block.startLine }
}

/** 只回答"这个文件还有没有冲突"，用于列表徽标。 */
function conflictCount(text) {
  return parseConflicts(text).count
}

/** 直接截取源文件行（保留行末 CR），避免使用展示用的、已去掉 CR 的数组。 */
function pick(lines, block, decision) {
  const { choice, customText } = decision
  const ours = block.startLine // 起始标记的下一行（0 起始下标）
  const end = block.endLine - 1
  const theirs = end - block.theirs.length
  if (choice === 'custom') {
    if (customText === '') return []
    // 末尾一个换行是最后一行的分隔符，不额外插入空行。新行沿用本块的行尾。
    const cr = lines[ours - 1].endsWith('\r') ? '\r' : ''
    return customText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').map(line => line + cr)
  }
  if (choice === 'theirs') return lines.slice(theirs, end)
  if (choice === 'base') return lines.slice(ours + block.ours.length + 1, theirs - 1)
  const own = lines.slice(ours, ours + block.ours.length)
  return choice === 'both' ? own.concat(lines.slice(theirs, end)) : own
}

/** 对同一版原文做整批预检，按原始行号一次拼接，任何一条失效都不改写。 */
function applyDecisions(source, parsed, decisions) {
  const failed = []
  const reject = () => ({ ok: false, text: source, applied: [], failed, remaining: parsed.count, ...failed[0] })
  const error = unclosedError(parsed)
  if (error) failed.push(error)
  else if (!Array.isArray(decisions) || !decisions.length) failed.push({ blockId: null, reason: 'bad-decisions' })
  if (failed.length) return reject()

  const byId = new Map()
  for (const decision of decisions) {
    const rawId = decision?.blockId
    const blockId = typeof rawId === 'string' && /^\d+$/.test(rawId) ? Number(rawId) : rawId
    if (!Number.isInteger(blockId) || blockId < 0) {
      failed.push({ blockId, reason: 'bad-block-id' })
      continue
    }
    const block = parsed.blocks[blockId]
    if (!block) {
      failed.push({ blockId, reason: 'not-found' })
    } else if (decision.blockKey !== undefined && decision.blockKey !== block.blockKey) {
      failed.push({ blockId, reason: 'changed' })
    } else if (!CHOICES.includes(decision.choice) || (decision.choice === 'base' && !block.base)) {
      failed.push({ blockId, reason: 'bad-choice' })
    } else if (decision.choice === 'custom' && (typeof decision.customText !== 'string' ||
      decision.customText.split('\n').some(line => MARKERS.ours.test(line.trimEnd())))) {
      failed.push({ blockId, reason: 'bad-custom' })
    } else {
      byId.set(blockId, decision)
    }
  }
  if (failed.length) return reject()

  const lines = source.split('\n')
  const chunks = []
  const applied = []
  let cursor = 0
  for (const block of parsed.blocks) {
    const decision = byId.get(block.id)
    if (!decision) continue
    const replacement = pick(lines, block, decision)
    chunks.push(lines.slice(cursor, block.startLine - 1), replacement)
    cursor = block.endLine
    applied.push({
      blockId: block.id,
      choice: decision.choice,
      addedLines: replacement.length,
      removedLines: block.lines,
    })
  }
  chunks.push(lines.slice(cursor))
  const out = chunks.flat()
  // 最后一行是无换行的结束标记时，替换内容也不应留下孤立的 CR。
  if (cursor === lines.length && out.length) out[out.length - 1] = out[out.length - 1].replace(/\r$/, '')
  return { ok: true, text: out.join('\n'), applied: applied.reverse(), failed, remaining: parsed.count - applied.length }
}

function resolveBlocks(text, decisions) {
  const source = String(text == null ? '' : text)
  return applyDecisions(source, parseConflicts(source), decisions)
}

function resolveBlock(text, blockId, choice, customText) {
  const result = resolveBlocks(text, [{ blockId, choice, customText }])
  if (!result.ok) return { ...result, changed: false }
  const { blockId: id, ...details } = result.applied[0]
  return { ...result, changed: true, resolved: { id, ...details } }
}

/** 每轮只处理前 500 个原始块。由用户决定是否继续下一轮。 */
function resolveAll(text, choice) {
  const source = String(text == null ? '' : text)
  const parsed = parseConflicts(source)
  if (!parsed.count) return { ok: true, text: source, remaining: 0, rounds: 0, partial: false, applied: [] }
  const decisions = parsed.blocks.slice(0, 500).map(block => ({ blockId: block.id, choice }))
  const result = applyDecisions(source, parsed, decisions)
  return { ...result, rounds: result.applied.length, partial: result.ok && result.remaining > 0 }
}

/**
 * Git 为把标记放在独立一行，可能在原本没有换行的文件末尾补上换行。
 * 仅当原始索引阶段和写回结果均以所选整段正文结尾时，才可去掉补出的换行。
 */
function selectedEnd(source, result) {
  if (!result.ok || !source.endsWith('\n') || !result.text.endsWith('\n')) return null
  const block = parseConflicts(source).blocks.at(-1)
  if (!block || block.endLine !== source.split('\n').length - 1) return null
  let side = result.applied.find(a => a.blockId === block.id)?.choice
  if (side === 'both') side = block.theirs.length ? 'theirs' : 'ours'
  const stage = { base: 1, ours: 2, theirs: 3 }[side]
  if (!stage || !block[side]?.length) return null

  const body = block[side].join('\n')
  const matches = text => {
    const normalized = text.replace(/\r\n/g, '\n')
    return normalized === body || normalized.endsWith('\n' + body)
  }
  const output = result.text
  const withoutEol = output.replace(/\r?\n$/, '')
  if (!matches(withoutEol)) return null
  return {
    stage,
    preserve(blobText) {
      return blobText && !blobText.endsWith('\n') && matches(blobText) ? withoutEol : output
    },
  }
}

/** 给 UI 用的摘要，包含逐块核对所需的双方和共同祖先原文。 */
function summarize(text) {
  const parsed = parseConflicts(text)
  return {
    count: parsed.count,
    blocks: parsed.blocks.map(b => ({
      id: b.id,
      blockKey: b.blockKey,
      startLine: b.startLine,
      endLine: b.endLine,
      lines: b.lines,
      kind: b.kind,
      oursLabel: b.oursLabel,
      theirsLabel: b.theirsLabel,
      baseLabel: b.baseLabel,
      oursText: b.oursText,
      theirsText: b.theirsText,
      baseText: b.baseText,
      oursLines: b.ours.length,
      theirsLines: b.theirs.length,
      baseLines: b.base ? b.base.length : 0,
      oursPreview: (b.ours[0] || '').slice(0, 120),
      theirsPreview: (b.theirs[0] || '').slice(0, 120),
      unclosed: Boolean(b.unclosed),
    })),
  }
}

/** 生成一段给 AI 的诊断材料：文件路径 + 冲突块原文（截断到安全长度）。 */
function buildDiagnosisPrompt(input = {}) {
  const path = String(input.path || '（未知文件）')
  const count = Number(input.count || 0)
  const text = String(input.text || '')
  const excerpt = text.length > 4000 ? `${text.slice(0, 4000)}\n…（已截断）` : text
  return [
    `我在${input.rebasing ? '变基' : '合并'}时遇到 Git 冲突，需要你帮我解决。文件：${path}`,
    count > 0 ? `一共 ${count} 个冲突块。` : '',
    input.rebasing
      ? '下面是带冲突标记的原文（<<<<<<< 是上游版本，======= 之后是正在重放的本地提交，||||||| 是共同祖先）：'
      : '下面是带冲突标记的原文（<<<<<<< 是我的当前进度，======= 之后是对方分支，||||||| 是共同祖先）：',
    '```',
    excerpt,
    '```',
    '请告诉我每个冲突块应该保留哪一边（或怎么合并），并给出最终可以直接写入文件的完整内容。',
    '注意：保留文件里与本次冲突无关的部分，不要顺带改动其他代码。',
  ]
    .filter(Boolean)
    .join('\n')
}

module.exports = {
  parseConflicts,
  conflictCount,
  resolveBlock,
  resolveBlocks,
  resolveAll,
  selectedEnd,
  summarize,
  buildDiagnosisPrompt,
  CHOICES,
}
