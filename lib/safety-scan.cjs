'use strict'
// 存档前安检：用 Git 候选树提供文件名和对象大小，分类规则也可独立使用。
// 目标是把新手最常踩的三类坑（密钥/隐私文件、超大文件、构建垃圾）在存档前拦下来。
const fs = require('node:fs')
const path = require('node:path')
const { git, validPath } = require('./write-guard.cjs')

const LARGE_LIMIT = 10 * 1024 * 1024

const SECRET_BASENAMES = new Set(['id_rsa', 'id_dsa', 'id_ed25519', 'id_ecdsa'])
const JUNK_SEGMENTS = new Set(['node_modules', 'dist', 'build'])
const REASONS = {
  secret: '可能是密钥或隐私配置文件，存档并上传后容易被别人看到。',
  large: '文件超过 10 MB，存进仓库会让之后每次下载都变慢。',
  junk: '这是构建产物或系统临时文件，通常不需要存进仓库。',
}

function normalize(filePath) {
  return String(filePath == null ? '' : filePath)
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .trim()
}

function basenameOf(rel) {
  const parts = rel.split('/')
  return parts[parts.length - 1] || ''
}

function isSecretPath(rel) {
  const base = basenameOf(rel)
  const lowerBase = base.toLowerCase()
  if (lowerBase === '.env') return true
  if (lowerBase.startsWith('.env.') && lowerBase !== '.env.example') return true
  if (/\.(pem|key)$/i.test(base)) return true
  if (SECRET_BASENAMES.has(lowerBase)) return true
  return /secret|credential/i.test(base)
}

function isJunkPath(rel) {
  const parts = rel.split('/')
  if (parts.some(part => JUNK_SEGMENTS.has(part))) return true
  const base = parts[parts.length - 1] || ''
  return base === '.DS_Store' || /\.log$/i.test(base)
}

function fileSize(stat, absPath) {
  try {
    const info = stat(absPath)
    const size = typeof info === 'number' ? info : info && info.size
    return Number.isFinite(size) ? size : null
  } catch {
    return null
  }
}

/**
 * 扫描待存档文件，返回 { safe, warnings }。
 * warnings: [{ path, reason, category: 'secret'|'large'|'junk', sizeBytes }]
 * opts.stat 可注入（测试用），默认 fs.statSync；opts.maxBytes 默认 10 MB。
 */
function scanPreSaveFiles(files, repoRoot, opts = {}) {
  const root = path.resolve(String(repoRoot || process.cwd()))
  const stat = typeof opts.stat === 'function' ? opts.stat : p => fs.statSync(p)
  const maxBytes = Number.isFinite(opts.maxBytes) ? Number(opts.maxBytes) : LARGE_LIMIT
  const seen = new Set()
  const warnings = []

  for (const file of Array.isArray(files) ? files : []) {
    const entry = typeof file === 'string' ? { path: file } : (file || {})
    if (!entry || entry.dir || entry.ignored) continue
    const rel = opts.blobs ? entry.path : normalize(entry.path)
    if (!rel || seen.has(rel)) continue
    seen.add(rel)

    const sizeBytes = opts.blobs ? entry.sizeBytes : fileSize(stat, path.isAbsolute(rel) ? rel : path.join(root, rel))
    let category = ''
    if (isSecretPath(rel)) category = 'secret'
    else if (sizeBytes !== null && sizeBytes > maxBytes) category = 'large'
    else if (isJunkPath(rel)) category = 'junk'
    if (!category) continue
    warnings.push({ path: rel, reason: REASONS[category], category, sizeBytes })
  }

  return { safe: warnings.length === 0, warnings }
}

// 路径用 NUL 分隔，保留空格。删除计入回执，但没有要写入的 blob。
// ls-tree -l 对缺失对象可能返回 BAD 且退出码为 0，不能按小文件放行。
async function scanTree(ex, base, tree, opts = {}) {
  const changes = new Map()
  if (base) {
    const raw = await git(ex, ['diff-tree', '-r', '--no-renames', '--name-status', '-z', base, tree, '--'], opts)
    const fields = raw.split('\0')
    if (fields.pop() !== '' || fields.length % 2) throw new Error('候选文件列表不完整。')
    for (let i = 0; i < fields.length; i += 2) {
      const name = fields[i + 1]
      if (!validPath(name) || !/^[AMDT]$/.test(fields[i])) throw new Error('无法确认待提交的路径：' + name)
      changes.set(name, fields[i])
    }
  }
  const blobs = []
  if (!base || changes.size) {
    const rows = (await git(ex, ['ls-tree', '-r', '-l', '-z', tree], opts)).split('\0')
    if (rows.pop() !== '') throw new Error('候选树不完整。')
    for (const row of rows) {
      const tab = row.indexOf('\t')
      const name = row.slice(tab + 1)
      if (tab < 0) throw new Error('无法解析候选树。')
      if (base && !changes.has(name)) continue
      const match = /^\d{6} blob (?:[a-f0-9]{40}|[a-f0-9]{64}) +(\d+)$/.exec(row.slice(0, tab))
      if (!validPath(name) || !match || !Number.isSafeInteger(Number(match[1]))) {
        throw new Error('无法检查文件大小或子模块：' + name)
      }
      if (!base) changes.set(name, 'A')
      blobs.push({ path: name, sizeBytes: Number(match[1]) })
    }
    if (blobs.length !== [...changes.values()].filter(status => status !== 'D').length) {
      throw new Error('候选树和待提交清单不一致。')
    }
  }
  const result = scanPreSaveFiles(blobs, ex.cwd, { blobs: true })
  for (const w of result.warnings) w.tracked = changes.get(w.path) !== 'A'
  return { ...result, paths: [...changes.keys()] }
}

module.exports = { scanTree, scanPreSaveFiles, LARGE_LIMIT, isSecretPath, isJunkPath }
