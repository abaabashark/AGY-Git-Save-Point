'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// Git Save Point · AI 提议层 (proposals.cjs)
//
// 纯函数：把 Agent 回推的 JSON 规范成可校验、可展示、可安全执行的提议；
// 同时生成四种受限上下文 Prompt。这里不碰 git、不碰文件系统。
// ─────────────────────────────────────────────────────────────────────────────

const path = require('node:path')
const { createHash } = require('node:crypto')
const GCONFLICT = require('./conflict.cjs')
const { validPath } = require('./write-guard.cjs')
const { formatCommitStyleRule } = require('./commit-style.cjs')

const CHOICES = GCONFLICT.CHOICES
const DIFF_LIMIT = 6000
const CONFLICT_LIMIT = 16000
const MAX_ENTRIES = 50

/**
 * 把用户/Agent 给的路径规范成仓库内相对路径。
 * 返回 null 表示非法：绝对路径、盘符、逃逸到仓库外、空路径、.git 内部路径。
 */
function normalizeRelPath(input) {
  if (typeof input !== 'string') return null
  if (input.includes('\0')) return null
  let value = input.trim().replace(/\\/g, '/')
  if (!value) return null
  if (/^[A-Za-z]:/.test(value) || value.startsWith('//')) return null
  if (value.startsWith('/') || value.startsWith('~')) return null
  value = value.replace(/^\.\/+/, '')
  const parts = []
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    parts.push(part)
  }
  if (parts.length === 0) return null
  if (parts.some(part => part.toLowerCase() === '.git')) return null
  return parts.join('/')
}

function bad(error, message, extra = {}) {
  return { ok: false, error, message, ...extra }
}

/**
 * 校验并规范化「智能存档」提议。
 * opts.isMerging 为 true 时，只允许一笔提交（合并提交不能拆）。
 */
function normalizeCommitProposal(cwd, args, opts = {}) {
  const isMerging = Boolean(opts.isMerging)
  const input = args && typeof args === 'object' ? args : {}
  const rawGroups = Array.isArray(input.groups) ? input.groups : []
  if (rawGroups.length === 0) {
    return bad('no-groups', '提议里没有任何提交分组')
  }

  const warnings = []
  const seen = new Set()
  const groups = []
  const windows = process.platform === 'win32' || /^[A-Za-z]:[\\/]/.test(cwd)
  for (let i = 0; i < rawGroups.length; i += 1) {
    const raw = rawGroups[i] && typeof rawGroups[i] === 'object' ? rawGroups[i] : {}
    const message = typeof raw.message === 'string' ? raw.message.trim() : ''
    if (!message) {
      return bad('bad-message', `第 ${i + 1} 组缺少提交说明`, { index: i })
    }
    if (!Array.isArray(raw.paths) || raw.paths.length === 0) {
      return bad('no-paths', `第 ${i + 1} 组没有选择任何文件`, { index: i })
    }
    const paths = []
    for (const candidate of raw.paths) {
      // 文件名首尾空格可能有意义；只在 Windows 路径中转换目录分隔符。
      const file = typeof candidate === 'string' ? candidate : ''
      const rel = (windows ? file.replace(/\\/g, '/') : file).replace(/^\.\//, '')
      if (!validPath(rel)) {
        return bad('bad-path', `第 ${i + 1} 组包含非法路径：${String(candidate)}`, {
          index: i,
          path: String(candidate),
        })
      }
      if (seen.has(rel)) {
        if (!warnings.includes(`重复文件已去重：${rel}`)) {
          warnings.push(`重复文件已去重：${rel}`)
        }
        continue
      }
      seen.add(rel)
      paths.push(rel)
    }
    if (paths.length === 0) {
      warnings.push(`第 ${i + 1} 组的文件全部与其他组重复，已跳过这一组`)
      continue
    }
    const group = {
      message: message.slice(0, 500),
      reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 500) : '',
      paths,
    }
    // 面板勾选分组时可能带 id；原样保留，便于宿主精确匹配未勾选的组。
    if (typeof raw.id === 'string' || typeof raw.id === 'number') group.id = String(raw.id)
    groups.push(group)
  }

  if (groups.length === 0) {
    return bad('no-paths', '所有提交分组的文件都与其他组重复，没有可提交的内容')
  }

  if (isMerging && groups.length > 1) {
    return bad('merge-split', '当前正在完成合并提交，不能拆分成多笔提交。请合并为 1 组，或先完成合并提交。')
  }

  const exclude = []
  if (Array.isArray(input.exclude)) {
    for (const raw of input.exclude) {
      if (!raw || typeof raw !== 'object') continue
      const rel = normalizeRelPath(raw.path)
      if (!rel) {
        warnings.push(`已忽略非法排除路径：${String(raw.path)}`)
        continue
      }
      if (exclude.some(item => item.path === rel)) continue
      exclude.push({
        path: rel,
        reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 300) : '',
        gitignore: Boolean(raw.gitignore),
      })
    }
  }

  return {
    ok: true,
    proposal: {
      kind: 'commits',
      cwd: path.resolve(String(cwd || '.')),
      summary: typeof input.summary === 'string' ? input.summary.trim().slice(0, 500) : '',
      splitRecommended: Boolean(input.splitRecommended),
      isMerging,
      groups,
      exclude,
      warnings,
    },
  }
}

function conflictVersion(text) {
  return createHash('sha256').update(text).digest('hex')
}

// 编号只在同一版文件中有效。连同上下文、换行和标记一起绑定，不能靠首行猜测。
function normalizeConflictProposal(filePath, fileText, args) {
  if (!validPath(filePath)) return bad('bad-path', `非法的仓库内路径：${String(filePath)}`)

  const parsed = GCONFLICT.parseConflicts(fileText)
  if (parsed.count === 0) return bad('no-conflicts', '这个文件里已经没有冲突块了')
  if (parsed.blocks.some(block => block.unclosed)) return bad('unclosed', '冲突缺少结束标记 >>>>>>>，请先检查原文。')
  const version = conflictVersion(fileText)
  const input = args && typeof args === 'object' ? args : {}
  const rawDecisions = Array.isArray(input.decisions) ? input.decisions : []
  if (rawDecisions.length === 0) return bad('no-decisions', '提议里没有任何冲突块选择')

  const warnings = []
  const byId = new Map()
  for (let i = 0; i < rawDecisions.length; i += 1) {
    const raw = rawDecisions[i] && typeof rawDecisions[i] === 'object' ? rawDecisions[i] : {}
    const blockId = typeof raw.blockId === 'string' && /^\d+$/.test(raw.blockId) ? Number(raw.blockId) : raw.blockId
    if (!Number.isInteger(blockId) || !parsed.blocks[blockId]) {
      return bad('bad-decision', `第 ${i + 1} 条选择的冲突块不存在：${String(raw.blockId)}`, { index: i })
    }
    const choice = typeof raw.choice === 'string' ? raw.choice.trim() : ''
    const block = parsed.blocks[blockId]
    if ((raw.blockKey !== undefined && raw.blockKey !== block.blockKey) ||
        (raw.version !== undefined && raw.version !== version)) {
      return bad('stale-proposal', '冲突块已变化，请重新读取文件。')
    }
    if (!CHOICES.includes(choice) || (choice === 'base' && !block.base)) {
      return bad('bad-decision', `第 ${i + 1} 条选择的处理方式不合法：${String(raw.choice)}`, { index: i })
    }
    if (choice === 'custom' && typeof raw.customText !== 'string') {
      return bad('bad-decision', `第 ${i + 1} 条选择是 custom，但没有提供 customText`, { index: i })
    }
    if (byId.has(blockId)) warnings.push(`冲突块 #${blockId} 重复出现，以最后一条为准`)
    byId.set(blockId, {
      blockId,
      blockKey: block.blockKey,
      version,
      choice,
      customText: choice === 'custom' ? raw.customText : undefined,
      reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 500) : '',
    })
  }

  return {
    ok: true,
    proposal: {
      kind: 'conflict',
      path: filePath,
      version,
      summary: typeof input.summary === 'string' ? input.summary.trim().slice(0, 500) : '',
      count: byId.size,
      decisions: [...byId.values()],
      warnings,
    },
  }
}

// 请求只能选取队列里的原决策。首次允许旧调用方只回传原始选择；
// 发生过重排后即使两块逐字相同，也必须提供刷新后的版本。
function selectConflictDecisions(proposal, body) {
  if (body.version !== undefined && body.version !== proposal.version) return null
  const byId = new Map(proposal.decisions.map(d => [d.blockId, d]))
  const selected = []
  for (const request of body.decisions) {
    const d = byId.get(request?.blockId)
    if (!d || d.choice !== request.choice || d.customText !== request.customText ||
        (request.blockKey !== undefined && request.blockKey !== d.blockKey) ||
        (request.version !== undefined && request.version !== proposal.version) ||
        (proposal.reindexed && !body.version && !request.version)) return null
    selected.push(d)
    byId.delete(d.blockId)
  }
  return selected
}

// 仅在插件自行完成的一次写回中，才知道哪些原始块已消失。
// 按原顺序逐一核实幸存块，无法一一对应时整张卡失效。
function advanceConflictProposal(proposal, before, result) {
  if (!result.remaining || proposal.version !== conflictVersion(before)) return null
  const removed = new Set(result.applied.map(item => item.blockId))
  const survivors = GCONFLICT.parseConflicts(before).blocks.filter(b => !removed.has(b.id))
  const next = GCONFLICT.parseConflicts(result.text).blocks
  if (survivors.length !== next.length || next.some((b, i) => b.unclosed || b.blockKey !== survivors[i].blockKey)) return null
  const version = conflictVersion(result.text)
  const byId = new Map(proposal.decisions.map(d => [d.blockId, d]))
  const decisions = []
  for (const [blockId, original] of survivors.entries()) {
    const d = byId.get(original.id)
    if (!d) continue
    if (original.blockKey !== d.blockKey) return null
    decisions.push({ ...d, blockId, version })
  }
  return decisions.length ? { ...proposal, version, reindexed: true, decisions, count: decisions.length, summary: '' } : null
}

// ── Prompt 构建 ────────────────────────────────────────────────────────────

function clipText(text, cap, marker) {
  const value = String(text == null ? '' : text)
  if (value.length <= cap) return value
  const tail = marker || '\n…（已截断）'
  const room = Math.max(0, cap - tail.length)
  return value.slice(0, room) + tail
}

function formatDiff(input, cap) {
  const parts = Array.isArray(input)
    ? input.map(item => (typeof item === 'string' ? item : `### ${item.path || '?'}\n${item.text || ''}`))
    : [String(input == null ? '' : input)]
  const joined = parts.filter(Boolean).join('\n')
  return clipText(joined, cap, '\n…（diff 已截断）')
}

function formatEntries(entries) {
  const list = Array.isArray(entries) ? entries.filter(Boolean).slice(0, MAX_ENTRIES) : []
  if (list.length === 0) return '（没有改动）'
  return list
    .map(item => {
      const adds = Number(item.adds) > 0 ? ` +${item.adds}` : ''
      const dels = Number(item.dels) > 0 ? ` -${item.dels}` : ''
      return `- ${item.state || '?'} ${item.path || '?'}${adds}${dels}`
    })
    .join('\n')
}

function formatConflictBlocks(blocks) {
  const list = Array.isArray(blocks) ? blocks : []
  if (list.length === 0) return '（没有解析到冲突块）'
  return list
    .map(block => {
      const lines = [
        `### 冲突块 #${block.id}（第 ${block.startLine}-${block.endLine} 行，${block.kind}）`,
        `<<<<<<< ${block.oursLabel || 'HEAD'}`,
        ...(block.ours || []),
      ]
      if (block.base) {
        lines.push(`||||||| ${block.baseLabel || 'base'}`, ...block.base)
      }
      lines.push('=======', ...(block.theirs || []), `>>>>>>> ${block.theirsLabel || 'theirs'}`)
      return lines.join('\n')
    })
    .join('\n\n')
}

function buildSmartSavePrompt(input = {}) {
  const isMerging = Boolean(input.isMerging)
  const diff = formatDiff(input.diffSnippets, DIFF_LIMIT)
  const styleRule = formatCommitStyleRule(input.commitStyle, input.commitStyleCustom)
  const groupsRule = isMerging
    ? [
        '【硬性要求】当前正在完成合并提交，不能拆分成多笔提交，只输出 1 组；',
        '不要把合并冲突的解决拆成多个 commit，否则会留下半合并状态。',
      ]
    : [
        '【硬性要求】请判断这些改动应该拆成 1 笔或多笔提交：',
        '同一功能/同一目的的改动放一组；重构、格式化、测试、临时调试文件不要混进功能提交。',
        '识别应排除的临时文件（日志、构建产物、本地配置），放进 exclude 并说明是否建议写入 .gitignore。',
      ]
  return [
    '你是 Git Save Point 的 AI 存档助手。请只输出方案，不要直接执行 git 命令。',
    '',
    `【仓库】${input.cwd || '（未知）'}`,
    `【分支】${input.branch || '（未知）'}`,
    `【状态】${isMerging ? '正在完成合并提交（MERGE_HEAD 存在）' : '普通工作区'}`,
    '',
    ...groupsRule,
    styleRule,
    '',
    '【改动清单】',
    formatEntries(input.entries),
    '',
    '【diff 节选】',
    diff || '（无 diff 内容）',
    '',
    '【必须回调】分析完成后，必须调用插件工具，参数格式：',
    `git_save_point(action: "propose_commits", ${requestArgument(input)}summary: "一句话总览", splitRecommended: true/false,`,
    '  groups: [{ message: "符合提交说明风格的摘要", reason: "为什么这一组", paths: ["相对/路径"] }],',
    '  exclude: [{ path: "相对/路径", reason: "为什么排除", gitignore: true/false }])',
    '',
    '注意：paths 必须是仓库内相对路径，不要用绝对路径或 ../；不要直接修改工作区；不要调用 git commit。',
  ].join('\n')
}

function requestArgument(input) {
  return input.requestId ? `requestId: ${JSON.stringify(input.requestId)}, ` : ''
}

function buildSmartConflictPrompt(input = {}) {
  const context = clipText(input.contextText, CONFLICT_LIMIT, '\n…（上下文已截断）')
  const prompt = [
    '你是 Git Save Point 的 AI 冲突解决助手。请逐块给出安全的融合方案，不要直接改文件。',
    '',
    `【仓库】${input.cwd || '（未知）'}`,
    `【冲突文件】${input.path || '（未知）'}`,
    '',
    '【决策要求】每个冲突块都必须给出：',
    input.rebasing ? '当前正在变基。ours 是上游版本，theirs 是正在重放的本地提交。' : '合并时 ours 是当前版本，theirs 是并入的版本。',
    '- blockId：冲突块编号（从 0 开始，必须与上面一致）',
    '- choice：ours | theirs | both | base | custom',
    '- customText：仅 choice=custom 时必填，写最终要写入文件的完整内容（空字符串表示删除该块）',
    '- reason：一句中文说明，解释为什么这样保留',
    '优先保留双方意图；不确定时选择更保守、可编译、可回滚的方案。',
    '',
    '【必须回调】给出决策后，必须调用插件工具：',
    `git_save_point(action: "propose_conflict_resolution", ${requestArgument(input)}path: "冲突文件相对路径", summary: "一句话总览",`,
    '  decisions: [{ blockId: 0, choice: "custom", customText: "融合后的完整代码", reason: "中文理由" }])',
    '',
    '不要直接执行 git add / git commit；不要改动冲突块之外的内容。',
    '',
    '【冲突块】',
    formatConflictBlocks(input.blocks),
    '',
    '【文件上下文节选】',
    context || '（无额外上下文）',
  ].join('\n')
  return clipText(prompt, CONFLICT_LIMIT, '\n…（材料已截断，完整内容请读取仓库文件）')
}

function buildReviewPrompt(input = {}) {
  const styleRule = formatCommitStyleRule(input.commitStyle, input.commitStyleCustom)
  return [
    '你是 Git Save Point 的代码审查助手。请审查下面尚未提交的改动，不要修改文件。',
    '',
    `【仓库】${input.cwd || '（未知）'}`,
    `【分支】${input.branch || '（未知）'}`,
    '',
    '【改动清单】',
    formatEntries(input.entries),
    '',
    '【diff 节选】',
    formatDiff(input.diffSnippets, DIFF_LIMIT) || '（无 diff 内容）',
    '',
    '请按以下结构用中文回答：',
    '1. 本次改动在做什么（3 句以内）；',
    '2. 潜在 bug / 风险 / 遗漏的边界情况；',
    '3. 建议拆成几笔提交，每笔的提交说明；',
    '4. 是否有应排除或写入 .gitignore 的临时文件。',
    styleRule,
    '',
    ...(input.aiAvailable === false ? ['请直接在会话里回复审查意见。'] : [
      '如果你给出了可执行的提交拆分建议，最后必须调用插件工具把方案推回面板：',
      `git_save_point(action: "propose_commits", ${requestArgument(input)}summary: "一句话总览", splitRecommended: true/false,`,
      '  groups: [{ message: "符合提交说明风格的摘要", paths: ["相对/路径"] }],',
      '  exclude: [{ path: "相对/路径", reason: "为什么排除", gitignore: true/false }])',
    ]),
    '不要直接运行 git add / git commit。',
  ].join('\n')
}

function buildExplainCommitPrompt(input = {}) {
  const detail = input.detail && typeof input.detail === 'object' ? input.detail : {}
  const files = Array.isArray(detail.files) ? detail.files.slice(0, 50) : []
  return [
    '你是 Git Save Point 的提交讲解助手。请用初学者能懂的中文解释这次提交，不要改代码。',
    '',
    `【仓库】${input.cwd || '（未知）'}`,
    `【提交】${input.hash || detail.hash || '（未知）'}`,
    `【标题】${detail.subject || '（无标题）'}`,
    files.length ? `【涉及文件】\n${files.map(file => `- ${typeof file === 'string' ? file : file.path}`).join('\n')}` : '',
    '',
    '【提交 diff 节选】',
    formatDiff(input.diffSnippets || detail.text, DIFF_LIMIT) || '（无 diff 内容）',
    '',
    '请回答：这次提交解决了什么问题、关键改动是什么、有没有值得注意的风险或后续 TODO。',
    '这是只读讲解任务：不要调用 git_save_point 修改任何内容，也不要执行 git 命令。',
  ]
    .filter(Boolean)
    .join('\n')
}

// ── 阶段 2：面板上下文问答 / 提议微调 / 自然语言编排 / 战报 ────────────────
// 统一上限：会话里的 Prompt 太长会挤掉历史、拖慢首 token，物料一律先截断。
const PROMPT_LIMIT = 8000

function normalizeFileList(files) {
  if (!Array.isArray(files)) return []
  const out = []
  for (const item of files) {
    if (out.length >= MAX_ENTRIES) break
    const text = typeof item === 'string' ? item : (item && typeof item.path === 'string' ? item.path : '')
    const value = text.trim().replace(/\\/g, '/').slice(0, 300)
    if (value && !out.includes(value)) out.push(value)
  }
  return out
}

function formatSummary(summary) {
  if (!summary) return '（没有统计）'
  if (typeof summary === 'string') return clipText(summary, 1200)
  if (Array.isArray(summary)) return formatEntries(summary)
  if (typeof summary !== 'object') return String(summary)
  const pairs = [
    ['changed', '改动文件'],
    ['staged', '已暂存'],
    ['unstaged', '未暂存'],
    ['untracked', '未跟踪'],
    ['untrackedDirs', '新目录'],
    ['conflicts', '冲突'],
    ['ignored', '已忽略'],
    ['files', '文件总数'],
  ]
  const lines = pairs
    .filter(([key]) => Number(summary[key]) > 0)
    .map(([key, label]) => `- ${label}：${Number(summary[key])}`)
  if (lines.length > 0) return lines.join('\n')
  try {
    const raw = JSON.stringify(summary)
    return raw && raw !== '{}' ? clipText(raw, 1200) : '（没有未提交改动）'
  } catch {
    return '（没有统计）'
  }
}

function buildAskContextPrompt(input = {}) {
  const question = clipText(String(input.question || '（用户没有填写具体问题）').trim(), 2000)
  const view = clipText(String(input.view || 'home'), 60)
  const branch = clipText(String(input.branch || '（未知）'), 200)
  const files = normalizeFileList(input.selectedFiles)
  const diff = formatDiff(input.diffSnippet, 4000)
  const commit = clipText(String(input.commitHash || ''), 80)
  const requestId = typeof input.requestId === 'string' ? input.requestId : ''
  const prompt = [
    '你是 Git Save Point 面板里的「随手问 AI」助手。请用初学者能懂的中文回答，不要直接执行 git 命令。',
    '',
    `【用户问题】${question}`,
    `【当前页面】${view}`,
    `【当前分支】${branch}`,
    commit ? `【当前存档】${commit}` : '',
    '',
    files.length
      ? `【已选文件（${files.length}）】\n${files.map(path => `- ${path}`).join('\n')}`
      : '【已选文件】没有勾选文件，回答时按整个工作区理解。',
    '',
    '【diff 片段】',
    diff || '（没有附带 diff）',
    '',
    '回答要求：先用 1–2 句给结论，再给依据；如果可能漏掉关联文件或存在风险，请直接点出来；不确定的地方要明说。',
    requestId
      ? `如果你建议的改动需要真正落地，只能通过 git_save_point 的 propose_action / propose_commits 推回确认卡，并带上 requestId: ${JSON.stringify(requestId)}；不要自己执行破坏性命令。`
      : '',
    '这是只读问答：不要修改文件，不要 git add / git commit，也不要执行破坏性命令。',
  ].filter(Boolean).join('\n')
  return clipText(prompt, PROMPT_LIMIT, '\n…（上下文已截断，完整内容请读取仓库文件）')
}

function buildRefineProposalPrompt(input = {}) {
  const type = input.proposalType === 'conflict'
    ? 'conflict'
    : input.proposalType === 'commits' ? 'commits' : 'unknown'
  const proposalId = clipText(String(input.proposalId || '（未知）'), 120)
  const originalSummary = clipText(String(input.originalSummary || '（原提议没有摘要）').trim(), 2000)
  const instruction = clipText(String(input.instruction || '（用户没有填写修改要求）').trim(), 2000)
  const requestId = typeof input.requestId === 'string' ? input.requestId : ''
  const tool = type === 'conflict' ? 'propose_conflict_resolution' : 'propose_commits'
  const prompt = [
    '你是 Git Save Point 的提议微调助手。用户在面板上对一张待确认的提议提出了修改要求。',
    '',
    `【提议 ID】${proposalId}`,
    `【提议类型】${type === 'unknown' ? '未知（请按用户要求判断是提交分组还是冲突决策）' : type}`,
    `【原提议摘要】${originalSummary}`,
    `【用户的修改要求】${instruction}`,
    '',
    '【工作方式】',
    '1. 先调用 git_save_point(snapshot) 了解当前工作区；需要细节时再用 diff / conflicts 读取；',
    `2. 按用户要求重新生成一整份完整方案，并通过 git_save_point(action: "${tool}") 推回；必须带上 requestId；`,
    '3. 新方案会整体替换旧卡，请输出完整字段，不要只给差异或口头说明；',
    type !== 'conflict'
      ? '4. 提交路径必须是仓库内相对路径；如果用户要求排除测试/文档，请收进 exclude，或拆成更少的组。'
      : '4. 冲突文件内容可能已变化：先读最新冲突块，blockId 必须与最新文件一致；「换保守方案」时优先可编译、可回滚、少改。',
    ...(type !== 'conflict' ? [formatCommitStyleRule(input.commitStyle, input.commitStyleCustom)] : []),
    '',
    requestId
      ? `【必须回调】git_save_point(action: "${tool}", requestId: ${JSON.stringify(requestId)}, …)`
      : `【必须回调】git_save_point(action: "${tool}", requestId: "<面板任务里的 requestId>", …)`,
    '不要直接 git add / git commit；不要执行破坏性命令；不要静默改文件。',
  ].join('\n')
  return clipText(prompt, PROMPT_LIMIT, '\n…（提议上下文已截断，完整内容请读取仓库文件）')
}

const NL_ACTION_KEYS = [
  'save', 'branch', 'sync', 'stash', 'pull', 'push', 'switchBranch', 'merge',
  'stage', 'unstage', 'restore', 'revert', 'rollback', 'rollbackSave',
  'stashPop', 'stashApply', 'stashDrop', 'resetHard', 'clean',
  'branchDelete', 'setIdentity', 'setRemote',
]

function buildNlOrchestratePrompt(input = {}) {
  const query = clipText(String(input.query || '').trim(), 2000)
  const branch = clipText(String(input.branch || '（未知）'), 200)
  const summary = formatSummary(input.summary)
  const requestId = typeof input.requestId === 'string' ? input.requestId : ''
  const prompt = [
    '你是 Git Save Point 的自然语言操作规划助手。用户的一句话可能包含多步 Git 操作。',
    '',
    `【用户指令】${query || '（空指令）'}`,
    `【当前分支】${branch}`,
    '【当前状态】',
    summary,
    '',
    '【工作方式】',
    '1. 先调用 git_save_point(snapshot) 了解现状；需要时再用 log / diff / branches / conflicts 查上下文；',
    '2. 把用户意图拆成可确认的小步骤，可以多步；每一步都推回一张可点击的确认卡，不要直接执行：',
    `   git_save_point(action: "propose_action", requestId: ${requestId ? JSON.stringify(requestId) : '"<面板任务里的 requestId>"'}, actionKey, input, reason)；`,
    '3. 不要把一个多步操作合并成一个大动作；步骤顺序要符合用户意图，每步 reason 用一句中文说明为什么先做它；',
    '4. 破坏性操作（丢弃、回滚、删除分支、强推、清理）只能通过 propose_action 交给用户确认，绝不能直接执行；',
    '5. 最后用中文一句话说明你拆成了几步、每步做什么。',
    '',
    `【可用 actionKey】${NL_ACTION_KEYS.join(', ')}`,
    '【input 约定】路径用仓库内相对路径；分支名用 branchName；多条路径用 paths 数组；需要用户填的字段缺失时不要猜，保留缺失让面板向用户询问。',
  ].join('\n')
  return clipText(prompt, PROMPT_LIMIT, '\n…（指令或状态已截断）')
}

function buildSummarizeTurnPrompt(input = {}) {
  const branch = clipText(String(input.branch || '（未知）'), 200)
  const summary = formatSummary(input.summary)
  const diff = formatDiff(input.diffSnippet, 5000)
  const recoveryLabel = clipText(String(input.recoveryLabel || ''), 300)
  const prompt = [
    '你是 Git Save Point 的「本轮战报」助手。请用白话总结 Agent 刚刚这一轮改了什么，以及有什么风险。',
    '',
    `【当前分支】${branch}`,
    recoveryLabel
      ? `【AI 保护点】${recoveryLabel}（如果改坏了，用户可以在面板里回滚到这里）`
      : '【AI 保护点】（这一轮没有记录到保护点）',
    '【改动统计】',
    summary,
    '',
    '【本轮 diff 片段】',
    diff || '（没有附带 diff，请按文件清单概括）',
    '',
    '请按下面结构用中文回答（不要逐行复述 diff）：',
    '1. 这一轮改了什么：按功能/文件分组，说清目的；',
    '2. 风险与副作用：可能影响哪些调用方、边界情况、未验证的部分；',
    '3. 建议下一步：需要补哪些测试/自查，存档该怎么拆、要不要先回滚。',
    '',
    '这是只读总结：不要修改文件，也不要执行 git 命令。',
  ].join('\n')
  return clipText(prompt, PROMPT_LIMIT, '\n…（改造内容已截断，完整内容请读取仓库文件）')
}

/**
 * 新提议入队时该替换哪些旧卡。
 * - 普通任务：沿用旧行为（同 taskKind 的提交卡 / 同路径的冲突卡）。
 * - 微调任务：除了同任务类型的新卡，还要关掉被微调的旧卡，避免一张卡两个版本。
 */
function replaceForProposal(kind, opts = {}) {
  const refineOf = typeof opts.refineOf === 'string' && opts.refineOf ? opts.refineOf : ''
  if (kind === 'conflict') {
    const path = typeof opts.path === 'string' ? opts.path : ''
    return old => {
      if (!old || old.kind !== 'conflict') return false
      if (refineOf && old.id === refineOf) return true
      return Boolean(path) && old.path === path
    }
  }
  const taskKind = opts.taskKind
  return old => {
    if (!old || old.kind !== 'commits') return false
    if (refineOf) return old.id === refineOf || old.taskKind === 'refineProposal'
    return old.taskKind === taskKind
  }
}

module.exports = {
  normalizeRelPath,
  normalizeCommitProposal,
  normalizeConflictProposal,
  conflictVersion,
  selectConflictDecisions,
  advanceConflictProposal,
  buildSmartSavePrompt,
  buildSmartConflictPrompt,
  buildReviewPrompt,
  buildExplainCommitPrompt,
  buildAskContextPrompt,
  buildRefineProposalPrompt,
  buildNlOrchestratePrompt,
  buildSummarizeTurnPrompt,
  replaceForProposal,
  DIFF_LIMIT,
  CONFLICT_LIMIT,
  MAX_ENTRIES,
  PROMPT_LIMIT,
}
