'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// Git Save Point · 提交规范定义与格式化 (commit-style.cjs)
//
// 单一事实来源：presets 枚举、配置归一化、自定义前缀提取、AI Prompt 规则生成。
// 不碰 git、不碰文件系统，供 index.js / commit-message.cjs / proposals.cjs 共用。
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_COMMIT_STYLE = 'zh-summary'
const CUSTOM_LIMIT = 300

const COMMIT_STYLES = [
  { id: 'zh-summary', label: '中文摘要', example: '修复登录状态校验' },
  { id: 'conventional-en', label: 'Conventional (英文)', example: 'feat: add export button' },
  { id: 'conventional-zh', label: 'Conventional (中文)', example: 'feat: 新增导出按钮' },
  { id: 'gitmoji', label: 'Emoji 前缀', example: '✨ 新增导出按钮' },
  { id: 'custom', label: '自定义规范', example: '[模块] 说明文字' },
]

const VALID_STYLES = new Set(COMMIT_STYLES.map(s => s.id))

/** 把外部/磁盘读出的提交风格字段归一化为合法值。 */
function normalizeCommitStyle(raw = {}) {
  const obj = raw && typeof raw === 'object' ? raw : {}
  const candidate = typeof obj.commitStyle === 'string' ? obj.commitStyle.trim() : ''
  const commitStyle = VALID_STYLES.has(candidate) ? candidate : DEFAULT_COMMIT_STYLE
  const customRaw = typeof obj.commitStyleCustom === 'string' ? obj.commitStyleCustom : ''
  const commitStyleCustom = customRaw.trim().slice(0, CUSTOM_LIMIT)
  return { commitStyle, commitStyleCustom }
}

// 启发式「AI 生成说明」里判断用户输入的是短前缀（如 "[前端]" / "JIRA-1:"）
// 还是整段自然语言规则（如 "用英文祈使句，不超过50字"）。
const RULE_SENTENCE_RE = /格式|要求|必须|不要|不能|使用|开头|结尾|不超过|例如|比如|规则|说明文字|风格|style|format|must|should|limit|always|never/i

/** 若自定义文本是简短前缀，则返回该前缀；若是一段自然语言规则，返回空串。 */
function extractCustomPrefix(custom) {
  const s = String(custom == null ? '' : custom).trim()
  if (!s || /[\r\n]/.test(s) || s.length > 36 || RULE_SENTENCE_RE.test(s)) return ''
  return s
}

/** 把自定义短前缀自然拼接到摘要前面（保留中文括号/冒号的贴合习惯）。 */
function prependCustomPrefix(prefix, body) {
  if (!prefix) return body
  if (!body) return prefix
  if (/[\s：】]$/.test(prefix)) return prefix + body
  return prefix + ' ' + body
}

/** 生成给 AI 智能存档 / 代码审查 / 微调提议用的提交规范提示段落。 */
function formatCommitStyleRule(commitStyle, commitStyleCustom) {
  const { commitStyle: style, commitStyleCustom: custom } = normalizeCommitStyle({
    commitStyle,
    commitStyleCustom,
  })
  switch (style) {
    case 'conventional-en':
      return '【提交说明风格】请严格使用英文 Conventional Commits 格式输出每组 message：`<type>(<可选 scope>): <祈使句英文摘要>`（例如 `feat(auth): validate refresh token`、`fix: handle empty diff`），type 可选 feat/fix/refactor/docs/test/chore/build。'
    case 'conventional-zh':
      return '【提交说明风格】请使用中文 Conventional Commits 格式输出每组 message：英文 type 前缀 + 冒号 + 简洁中文摘要（例如 `feat(登录): 新增令牌刷新`、`fix: 修复空差异报错`），type 可选 feat/fix/refactor/docs/test/chore/build。'
    case 'gitmoji':
      return '【提交说明风格】请使用 Emoji 分类前缀 + 简洁中文摘要输出每组 message（例如 `✨ 新增导出功能`、`🐛 修复空状态报错`、`🧪 补充单元测试`、`📝 更新文档`、`🧹 整理配置`）。'
    case 'custom':
      if (custom) {
        return `【提交说明风格（用户自定义）】请严格遵守以下提交说明规范生成每组 message（若用户填写的是固定前缀，请每条都以该前缀开头）：\n${custom}`
      }
      // 自定义未填内容时回退到默认中文摘要
      return '【提交说明风格】请使用简洁明了的中文摘要作为每组 message（例如 `修复登录状态校验`、`新增导出功能`），无需英文前缀。'
    case 'zh-summary':
    default:
      return '【提交说明风格】请使用简洁明了的中文摘要作为每组 message（例如 `修复登录状态校验`、`新增导出功能`），无需英文前缀。'
  }
}

module.exports = {
  DEFAULT_COMMIT_STYLE,
  CUSTOM_LIMIT,
  COMMIT_STYLES,
  VALID_STYLES,
  normalizeCommitStyle,
  extractCustomPrefix,
  prependCustomPrefix,
  formatCommitStyleRule,
}
