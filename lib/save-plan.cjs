'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const guard = require('./write-guard.cjs')
const refs = require('./commit-ref.cjs')
const { scanTree } = require('./safety-scan.cjs')

function stale() {
  return Object.assign(new Error('仓库、分支、存档范围或文件内容已变化，请刷新后重新确认。'), { code: 'scope-changed' })
}

// 预演也要运行 Git 的 clean 过滤及换行转换。临时对象库只读借用原仓库对象，
// 取消安检时连同新生成的敏感 blob 一起清理，不向真实索引或对象库写入。
async function withPreviewIndex(ex, fn) {
  const [index, objects] = await Promise.all([
    guard.indexPath(ex),
    guard.git(ex, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).then(s => s.replace(/\r?\n$/, '')),
  ])
  if (!path.isAbsolute(objects) || objects.includes('\ufffd')) throw new Error('无法确认 Git 对象库位置。')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsp-preview-'))
  try {
    const tmp = path.join(dir, 'index')
    guard.copyIndex(index, tmp)
    const env = {
      GIT_INDEX_FILE: tmp,
      GIT_OBJECT_DIRECTORY: dir,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects.replace(/\\/g, '/')),
    }
    return await fn({ env })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

async function candidate(ex, opts, { amend, message, original, all, target } = {}) {
  const location = await refs.location(ex)
  const { head } = location
  const run = args => guard.git(ex, args, opts)
  if (await run(['ls-files', '-u', '-z'])) throw new Error('仍有未解决的冲突，请先解决并暂存。')
  const staged = !all && !!(await run(['diff', '--cached', '--no-renames', '--name-only', '-z', '--']))
  if (!staged) await run(['add', '-A'])
  const tree = (await run(['write-tree'])).trim()
  const scan = await scanTree(ex, head, tree, opts)
  if (staged) for (const warning of scan.warnings) warning.tracked = true
  const scope = scan.paths.length ? (staged ? 'staged' : 'all')
    : amend && message && message !== original ? 'message' : 'nothing'
  const token = createHash('sha256').update(JSON.stringify([
    location, scope, tree, amend ? ['amend', message] : target || 'save',
  ])).digest('hex')
  return { ...scan, scope, token, tree, ...location, all }
}

async function previewSave(ex, input) {
  return withPreviewIndex(ex, opts => candidate(ex, opts, input))
}

function authorize(plan, token, riskConfirmed) {
  if (token !== undefined && token !== plan.token) throw stale()
  if (!plan.safe && !(token === plan.token && riskConfirmed === true)) {
    throw Object.assign(new Error('发现需要确认的文件，请先查看存档安检。'), {
      code: 'save-risk', token: plan.token, warnings: plan.warnings,
    })
  }
}

// Git 在锁内只收到索引副本。add 或 commit 失败时原索引逐字节保留。
// 真实提交重新生成树并与安检通过的树比较，绝不执行第二次未核验的 add。
async function commitSave(ex, plan, args) {
  return refs.withCommitIndex(ex, plan, async env => {
    const run = a => guard.git(ex, a, { env })
    if (await run(['ls-files', '-u', '-z'])) throw stale()
    if (plan.scope === 'all') {
      if (!plan.all && await run(['diff', '--cached', '--name-only', '-z', '--'])) throw stale()
      await run(['add', '-A'])
    }
    if ((await run(['write-tree'])).trim() !== plan.tree) throw stale()
    await refs.checkTarget(ex, plan)
    const amend = args[1] === '--amend'
    try {
      const hash = await refs.publish(ex, plan, args.at(-1), { env, amend, reuse: amend && args[2] === '--no-edit' })
      return { ok: true, hash, branch: plan.branch, paths: plan.paths, stdout: hash, stderr: '' }
    } catch (err) {
      if (err.changedTree) {
        // 回执列出钩子改过的范围和原 HEAD，未将改过的树发布到分支。
        err.paths = (await scanTree(ex, plan.head, err.changedTree)).paths
        err.hash = plan.head
        err.committed = false
      }
      throw err
    }
  })
}

// 展示范围时不做 git add（也不触发 clean 过滤器）。v2 提供索引对象 ID；
// 空暂存区时仅对本轮变更的磁盘文件读内容，目录按真实路径计数。
async function saveView(ex) {
  const raw = await guard.git(ex, ['status', '--porcelain=v2', '--branch', '--no-renames', '-z', '-uall'])
  const rows = raw.split('\0')
  if (rows.pop() !== '') throw stale()
  const hash = createHash('sha256').update(ex.cwd)
  const staged = [], disk = []
  let branch, head
  for (const row of rows) {
    if (row.startsWith('# branch.')) {
      if (row.startsWith('# branch.oid ')) head = row.slice('# branch.oid '.length)
      if (row.startsWith('# branch.head ')) branch = row.slice('# branch.head '.length)
      continue
    }
    if (row.startsWith('? ')) {
      disk.push(row.slice(2))
      continue
    }
    const m = /^1 (.)(.) \S+ \d+ (\d+) \d+ \w+ (\w+) ([\s\S]+)$/.exec(row)
    if (!m || !guard.validPath(m[5])) throw stale()
    if (m[1] !== '.') staged.push([m[5], m[3], m[4]])
    else disk.push(m[5])
  }
  if (!head || !branch || branch.includes('\ufffd')) throw stale()
  if (head === '(initial)') head = null
  if (branch === '(detached)') branch = null
  hash.update(JSON.stringify([branch, head, staged]))
  if (!staged.length) {
    for (const p of disk) {
      const file = path.join(ex.cwd, p)
      const exists = guard.checkFile(ex.cwd, p)
      const stat = exists && fs.lstatSync(file)
      hash.update(JSON.stringify([p, stat && stat.mode, stat && stat.size]))
      if (!exists) continue
      if (stat.isSymbolicLink()) hash.update(fs.readlinkSync(file, 'buffer'))
      else for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
    }
  }
  const paths = staged.length ? staged.map(([p]) => p) : disk
  return { head, branch, paths, saveToken: 'view-' + hash.digest('hex'), staged: !!staged.length }
}

async function checkView(ex, plan, expected) {
  if (expected === undefined || expected === plan.token) return
  const view = await saveView(ex)
  if (expected !== view.saveToken || view.head !== plan.head ||
      (view.branch ? 'refs/heads/' + view.branch : null) !== plan.branch ||
      view.staged !== (plan.scope === 'staged') || view.paths.length !== plan.paths.length) throw stale()
  const names = new Set(plan.paths)
  if (view.paths.some(p => !names.has(p))) throw stale()
}

function ignoreWarnings(ex, plan, token) {
  if (!token || plan.token !== token || !plan.warnings.length) throw stale()
  if (plan.warnings.some(w => w.tracked)) throw new Error('已跟踪或已暂存的文件不会被 .gitignore 排除，请先检查暂存内容。')
  const rules = plan.warnings.map(w => {
    if (/[\r\n]/.test(w.path) || w.path === '.gitignore') throw new Error('无法安全生成忽略规则，请手动检查。')
    return '/' + w.path.replace(/[ *?\[\]]/g, '\\$&')
  })
  const file = path.join(ex.cwd, '.gitignore')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('.gitignore 不是独立普通文件。')
  const before = stat && fs.readFileSync(file)
  const prefix = before?.length && before.at(-1) !== 10 ? '\n' : ''
  fs.appendFileSync(file, prefix + rules.join('\n') + '\n', { flag: stat ? 'a' : 'ax' })
}

module.exports = { withPreviewIndex, previewSave, authorize, commitSave, stale, saveView, checkView, ignoreWarnings }
