'use strict'

const {
  normalizeCommitStyle,
  extractCustomPrefix,
  prependCustomPrefix,
} = require('./commit-style.cjs')

/** 自动提交说明生成器（启发式，零依赖）。
 *  设计原则：不猜测业务语义，只用可从变更形态确凿推断的事实
 *  （新增/修改/删除/重命名的数量、文件类型、测试与文档标记），
 *  生成一句可读的中文/英文说明；用户可在输入框里继续改。*/

/** 文件名是否属于测试代码。*/
function isTestFile(p) {
  const s = String(p || '').toLowerCase()
  return /(^|[/\\])(tests?|__tests__|spec)([/\\]|$)/.test(s) || /[._-](test|spec)\.[a-z]+$/.test(s)
}

/** 文件名是否属于文档。*/
function isDocFile(p) {
  const s = String(p || '').toLowerCase()
  return /\.(md|markdown|txt|rst|adoc|mdx)$/.test(s) || /(^|[/\\])(docs?|documentation)([/\\]|$)/.test(s)
}

/** 是否构建/依赖配置。*/
function isConfigFile(p) {
  const s = String(p || '').toLowerCase()
  return /(^|[/\\])(package\.json|pnpm-lock\.yaml|yarn\.lock|package-lock\.json|requirements\.txt|pyproject\.toml|cargo\.toml|go\.mod|makefile|dockerfile|\.env\.example)$/.test(s)
}

/** 取文件基础名（去目录）供展示。*/
function baseName(p) {
  const s = String(p || '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i >= 0 ? s.slice(i + 1) : s
}

/** 会真正进入这次存档的条目：ignored / clean 一律不算（它们不可能被提交）。*/
function commitEntries(snap) {
  const entries = (snap && Array.isArray(snap.entries)) ? snap.entries : []
  return entries.filter(e => e && e.state !== 'ignored' && e.state !== 'clean' && !e.ignored)
}

function classify(e) {
  if (e.state === 'deleted') return 'deleted'
  if (e.state === 'renamed') return 'renamed'
  if (e.state === 'added' || e.untracked) return 'added'
  if (e.state === 'conflict') return 'modified'
  return 'modified'
}

/**
 * 生成双语及按偏好风格格式化后的提交说明。
 * @param {{entries?: Array, stats?: Object, summary?: Object}} snap repository.read() 的快照
 * @param {{commitStyle?: string, commitStyleCustom?: string}} [opts]
 * @returns {{ zh: string, en: string, text: string, style: string, source: 'heuristic' }}
 */
function generateCommitMessage(snap, opts = {}) {
  const { commitStyle, commitStyleCustom } = normalizeCommitStyle(opts)
  const entries = commitEntries(snap)
  const out = { zh: '', en: '', text: '', style: commitStyle, source: 'heuristic' }
  if (entries.length === 0) return out

  const counts = { added: 0, modified: 0, deleted: 0, renamed: 0 }
  const addedNames = []
  let tests = 0
  let docs = 0
  let configs = 0
  for (const e of entries) {
    const kind = classify(e)
    counts[kind] += 1
    const p = e.path || ''
    if (kind === 'added' && addedNames.length < 2) addedNames.push(baseName(p))
    if (isTestFile(p)) tests += 1
    if (isDocFile(p)) docs += 1
    if (isConfigFile(p)) configs += 1
  }
  const { added, modified, deleted, renamed } = counts
  const total = entries.length

  const zh = []
  const en = []
  const suffixZh = total > 2 ? ' 等' : ''
  const suffixEn = total > 2 ? ' and more' : ''
  let type = 'chore'
  let emoji = '🧹'

  if (added > 0 && modified === 0 && deleted === 0 && renamed === 0) {
    // 纯新增：最常见的新功能/新文件场景。
    if (docs === total) {
      type = 'docs'
      emoji = '📝'
      zh.push(`新增文档：${addedNames.join('、')}${suffixZh}`)
      en.push(`add documentation: ${addedNames.join(', ')}${suffixEn}`)
    } else if (tests === total) {
      type = 'test'
      emoji = '🧪'
      zh.push(`新增测试：${addedNames.join('、')}${suffixZh}`)
      en.push(`add tests: ${addedNames.join(', ')}${suffixEn}`)
    } else {
      type = 'feat'
      emoji = '✨'
      zh.push(`新增 ${total} 个文件（${addedNames.join('、')}${suffixZh}）`)
      en.push(`add ${total} file(s) (${addedNames.join(', ')}${total > 2 ? ', ...' : ''})`)
    }
  } else if (docs === total && modified > 0) {
    type = 'docs'
    emoji = '📝'
    zh.push(`更新文档（共 ${total} 处）`)
    en.push(`update documentation (${total} file(s))`)
  } else if (configs > 0 && configs === total) {
    type = 'build'
    emoji = '🧹'
    zh.push('调整构建/依赖配置')
    en.push('update build/dependency config')
  } else if (added === 0 && deleted === 0 && renamed === 0 && modified > 0) {
    type = tests === total ? 'test' : 'refactor'
    emoji = tests === total ? '🧪' : '✨'
    zh.push(tests === total ? '完善测试逻辑' : `调整 ${modified} 个文件的逻辑`)
    en.push(tests === total ? 'refine tests' : `update logic in ${modified} file(s)`)
  } else {
    // 混合变更：中英各自拼装（绝不把中文片段塞进英文句子里）。
    type = 'chore'
    emoji = '🧹'
    const zhSeg = []
    const enSeg = []
    if (added) { zhSeg.push(`新增 ${added}`); enSeg.push(`${added} added`) }
    if (modified) { zhSeg.push(`修改 ${modified}`); enSeg.push(`${modified} modified`) }
    if (deleted) { zhSeg.push(`删除 ${deleted}`); enSeg.push(`${deleted} deleted`) }
    if (renamed) { zhSeg.push(`重命名 ${renamed}`); enSeg.push(`${renamed} renamed`) }
    zh.push(`更新 ${total} 个文件（${zhSeg.join('、')}）`)
    en.push(`update ${total} file(s): ${enSeg.join(', ')}`)
  }

  if (tests > 0 && docs !== total && tests !== total && !zh[0].includes('测试')) {
    zh.push('含测试更新')
    en.push('incl. tests')
  }

  const zhText = zh.join('，')
  const enText = en.join(', ')
  let text = zhText
  if (commitStyle === 'conventional-en') text = `${type}: ${enText}`
  else if (commitStyle === 'conventional-zh') text = `${type}: ${zhText}`
  else if (commitStyle === 'gitmoji') text = `${emoji} ${zhText}`
  else if (commitStyle === 'custom') {
    const prefix = extractCustomPrefix(commitStyleCustom)
    text = prefix ? prependCustomPrefix(prefix, zhText) : zhText
  }

  return { zh: zhText, en: enText, text, style: commitStyle, source: 'heuristic' }
}

module.exports = { generateCommitMessage, commitEntries, isTestFile, isDocFile, isConfigFile, baseName }
