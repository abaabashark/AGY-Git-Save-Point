'use strict'
// 写入前只使用 Git 返回的完整、仓库相对、NUL 分隔的字面路径。
const fs = require('node:fs')
const path = require('node:path')

const literal = { GIT_LITERAL_PATHSPECS: '1' }

function validPath(p) {
  return typeof p === 'string' && p.isWellFormed() && !/[\0\ufffd\\]/.test(p) &&
    !/^[A-Za-z]:/.test(p) && p.split('/').every(part =>
      part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' &&
      (process.platform !== 'win32' || !/[:*?"<>|\x01-\x1f]|[. ]$/.test(part)))
}

function checkFile(root, p) {
  if (!validPath(p)) throw new Error('无法安全识别文件路径：' + p)
  const parts = p.split('/')
  let current = root
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) return false
    if (i === parts.length - 1) {
      if (stat.isFile() || stat.isSymbolicLink()) return true
    } else if (stat.isDirectory() && !stat.isSymbolicLink()) continue
    throw new Error('路径与本地目录、链接或忽略项冲突，已停止写入：' + p)
  }
}

async function git(ex, args, opts) {
  const result = await ex.runSafe(args, opts)
  if (!result.ok) throw new Error(result.error?.raw || result.error?.plain || 'Git 查询失败：' + args[0])
  return result.stdout
}

function pathsZ(out) {
  if (out === '') return new Set()
  if (!out.endsWith('\0')) throw new Error('Git 路径列表不完整，已停止写入。')
  const paths = out.slice(0, -1).split('\0')
  if (!paths.every(validPath)) throw new Error('Git 返回无法安全识别的文件路径，已停止写入。')
  return new Set(paths)
}

async function resolveCommit(ex, rev) {
  const r = await ex.runSafe(['rev-parse', '-q', '--verify', '--end-of-options', rev + '^{commit}'])
  if (!r.ok && r.error?.code === 1) {
    throw Object.assign(new Error('找不到可读取的存档：' + rev), { code: 'missing-commit' })
  }
  if (!r.ok || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(r.stdout.trim())) {
    throw new Error(r.error?.raw || '无法验证存档：' + rev)
  }
  return r.stdout.trim()
}

async function treeEntries(ex, tree, opts) {
  // ls-tree 仅列名称时不会读取 blob，-l 对缺失对象返回 BAD（退出码仍是 0）。
  const out = await git(ex, ['ls-tree', '-r', '-z', '-l', tree], opts)
  const rows = out.split('\0')
  const entries = new Map()
  if (rows.pop() !== '') throw new Error('Git 路径列表不完整，已停止写入。')
  for (const row of rows) {
    const tab = row.indexOf('\t')
    const p = row.slice(tab + 1)
    const m = /^(100644|100755|120000) blob ([a-f0-9]{40}|[a-f0-9]{64}) +(\d+)$/.exec(row.slice(0, tab))
    if (tab < 0 || !m || !Number.isSafeInteger(Number(m[3])) || !validPath(p) || entries.has(p)) {
      throw new Error('目标树包含无法读取的文件、子模块或不可靠路径：' + p)
    }
    entries.set(p, { mode: m[1], oid: m[2], size: Number(m[3]) })
  }
  return entries
}

async function treePaths(ex, tree) {
  return new Set((await treeEntries(ex, tree)).keys())
}

async function inventory(ex) {
  const root = (await git(ex, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '')
  if (!root || root.includes('\ufffd') || path.relative(root, ex.cwd)) throw new Error('无法确认仓库根目录。')
  const tracked = pathsZ(await git(ex, ['ls-files', '-z', '--cached']))
  const untracked = pathsZ(await git(ex, ['ls-files', '-z', '--others', '--exclude-standard']))
  function inspect(p) {
    const exists = checkFile(root, p)
    if (exists && !tracked.has(p) && !untracked.has(p)) {
      throw new Error('本地文件已被忽略或路径状态不明，不能覆盖或删除：' + p)
    }
    return exists
  }
  return { root, tracked, untracked, inspect }
}

// 冻结操作前的清单。目标 .gitignore 写入后绝不重新枚举待删项。
async function planTree(ex, rev) {
  const target = await resolveCommit(ex, rev)
  const keep = await treePaths(ex, target)
  const files = await inventory(ex)
  const remove = []
  const present = new Set()
  const names = new Map()
  for (const p of new Set([...keep, ...files.tracked, ...files.untracked])) {
    if (process.platform === 'win32' || process.platform === 'darwin') {
      const key = p.normalize().toLowerCase()
      if (names.has(key) && names.get(key) !== p) throw new Error('文件路径可能指向同一文件：' + p)
      names.set(key, p)
    }
    if (files.inspect(p)) {
      if (keep.has(p)) present.add(p)
      else remove.push(p)
    }
  }
  return { ...files, target, keep, present, remove }
}

async function indexPath(ex) {
  const file = (await git(ex, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).replace(/\r?\n$/, '')
  if (!path.isAbsolute(file) || file.includes('\ufffd')) throw new Error('无法确认暂存区位置。')
  return file
}

function copyIndex(index, tmp) {
  const stat = fs.lstatSync(index, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile()) throw new Error('暂存区不是普通文件。')
  fs.copyFileSync(index, tmp, fs.constants.COPYFILE_EXCL)
}

// 在 Git 约定的锁内读取最新索引。只有整个操作成功后才原子替换。
// 回调期间其他 Git 客户端仍可读取原索引，无法插入未受保护的暂存版本。
async function withLockedIndex(ex, fn, publish) {
  const index = await indexPath(ex)
  const lock = index + '.lock'
  const tmp = index + '.gsp-' + require('node:crypto').randomUUID()
  const fd = fs.openSync(lock, 'wx')
  const ownsLock = () => {
    const actual = fs.lstatSync(lock, { bigint: true, throwIfNoEntry: false })
    const held = fs.fstatSync(fd, { bigint: true })
    return actual && actual.ino === held.ino && actual.dev === held.dev
  }
  try {
    copyIndex(index, tmp)
    // 整树提交不接受路径参数。不要把内部的字面匹配模式传给用户钩子。
    const env = publish ? { GIT_INDEX_FILE: tmp } : { ...literal, GIT_INDEX_FILE: tmp }
    const out = await fn(env)
    const install = () => {
      if (!ownsLock()) throw new Error('暂存区锁已变化，无法同步。')
      fs.renameSync(tmp, index)
    }
    if (out.ok && publish) await publish(out, env, install)
    else if (out.ok && fs.existsSync(tmp)) install()
    return out
  } finally {
    const owned = ownsLock()
    fs.closeSync(fd)
    if (owned) fs.unlinkSync(lock)
    fs.rmSync(tmp, { force: true })
    fs.rmSync(tmp + '.lock', { force: true })
  }
}

async function currentHead(ex) {
  try { return await resolveCommit(ex, 'HEAD') } catch (err) {
    if (err.code !== 'missing-commit') throw err
    // 只有分支引用确实还不存在时才是首次提交前的仓库。
    const branch = (await git(ex, ['symbolic-ref', 'HEAD'])).trim()
    const ref = await ex.runSafe(['show-ref', '--verify', '--quiet', branch])
    if (ref.ok || ref.error?.code !== 1) throw err
    return null
  }
}

function checkOperation(dir) {
  for (const name of ['MERGE_HEAD', 'REBASE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })) {
      throw new Error('无法完整备份进行中的合并、变基或拣选（' + name + '），已停止操作。')
    }
  }
}

module.exports = { currentHead, checkOperation, indexPath, copyIndex, withLockedIndex, validPath, checkFile, git, pathsZ, resolveCommit, treeEntries, treePaths, inventory, planTree, literal }
