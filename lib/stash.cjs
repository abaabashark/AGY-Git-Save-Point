'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const guard = require('./write-guard.cjs')
const { git } = guard

const STALE = '草稿已失效或编号已变化，请从刷新后的列表重新选择。'
const UNSAFE = '无法安全核对草稿记录，未删除草稿。请刷新列表并核对 Git 草稿箱。'
const LOG = 'logs/refs/stash'
const REF = 'refs/stash'
const PACKED = 'packed-refs'
const files = [REF, LOG, PACKED]
const digest = data => createHash('sha256').update(data).digest('hex')

function check(ok) {
  if (!ok) throw new Error(UNSAFE)
}

function stamp(file) {
  const s = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!s) return ''
  check(s.isFile())
  return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':')
}

// 同一提交、相同说明甚至相同秒数可重复出现。确认绑定整份原始日志、文件代次及该代内的序号。
function generation(log) {
  const before = stamp(log)
  if (!before) return {}
  const raw = fs.readFileSync(log)
  check(stamp(log) === before)
  return { raw, version: digest(JSON.stringify([log, before, digest(raw)])) }
}

// 放回后删除未成功时，同一执行器只允许重新核对并删除，不再放回。
// 编号可能移动，因此按对象和说明标记；真正删除时仍须核对本代 stashId。
const pendingDrops = new WeakMap()
const draftKey = item => item.oid + ' ' + item.subject
function markApplied(ex, item) {
  if (!pendingDrops.has(ex)) pendingDrops.set(ex, new Set())
  pendingDrops.get(ex).add(draftKey(item))
}

async function listStashes(ex) {
  // 普通仓库保持列表读取只需一次 Git 查询。关联工作树使用共享目录。
  const local = path.join(ex.cwd, '.git')
  const dir = fs.lstatSync(local, { throwIfNoEntry: false })?.isDirectory()
    ? local : (await git(ex, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).replace(/\r?\n$/, '')
  const log = path.join(fs.realpathSync.native(dir), LOG)
  const before = stamp(log)
  const text = await git(ex, ['stash', 'list', '-z', '--format=%gd%x00%H%x00%aI%x00%gs%x00%P'])
  const { version, raw } = generation(log)
  if (stamp(log) !== before) throw new Error(STALE)
  const fields = text.split('\0')
  check(fields.pop() === '' && fields.length % 5 === 0)
  const items = []
  const id = version || digest(text)
  for (let i = 0; i < fields.length; i += 5) {
    const ref = fields[i]
    check(ref === 'stash@{' + items.length + '}')
    items.push({ ref, oid: fields[i + 1], date: fields[i + 2], subject: fields[i + 3],
      parents: fields[i + 4].split(' '), stashId: digest(id + ref) })
  }
  if (raw?.length) {
    // Git 可能跳过无法解析的记录；此时不能用可见行号定位原始条目。
    const entries = rows(raw, items[0]?.oid.length).reverse()
    check(entries.length === items.length && entries.every((row, i) => row.oid === items[i].oid))
  }
  for (const item of items) {
    if (pendingDrops.get(ex)?.has(draftKey(item))) item.dropOnly = true
  }
  return items
}

function bytes(file) {
  return stamp(file) ? fs.readFileSync(file) : null
}

function matches(a, b) {
  return a === null ? b === null : b !== null && a.equals(b)
}

function tip(loose, packed) {
  if (loose) return loose.toString('latin1').replace(/\n$/, '')
  return /^([a-f0-9]+) refs\/stash$/m.exec(packed?.toString('latin1'))?.[1]
}

// 仅核验 Git 产生的文件。latin1 保证非 UTF-8 说明也能逐字节比较。
function rows(data, width) {
  if (!data) return []
  const lines = data.toString('latin1').split('\n')
  check(lines.pop() === '' && lines.length)
  return lines.map(line => {
    const [prev, oid] = line.split(' ', 2)
    check(prev?.length === width && oid?.length === width && /^[a-f0-9]+$/.test(prev + oid))
    return { prev, oid, rest: line.slice(width) }
  })
}

function verifyDrop(before, after, plan) {
  const width = plan.oid.length
  const expected = rows(before[LOG], width)
  check(expected.at(-1)?.oid === tip(before[REF], before[PACKED]))
  const index = expected.length - 1 - Number(plan.ref.slice(7, -1))
  check(expected[index]?.oid === plan.oid)
  expected.splice(index, 1)
  const actual = rows(after[LOG], width)
  check(actual.length === expected.length && tip(after[REF], after[PACKED]) === expected.at(-1)?.oid)
  for (const [i, row] of actual.entries()) {
    check(row.rest === expected[i].rest && row.prev === (actual[i - 1]?.oid || '0'.repeat(width)))
  }
  // 最后一条被删除时 Git 也可能需要清掉 packed-refs 里的旧值。其他字节必须原样保留。
  if (!matches(before[PACKED], after[PACKED])) {
    check(!actual.length && before[PACKED] && after[PACKED] &&
      before[PACKED].toString('latin1').replace(/^[a-f0-9]+ refs\/stash\n/m, '') === after[PACKED].toString('latin1'))
  }
}

// 文件后端的真实 Git 写锁。只释放本次独占创建的文件，不接管已有锁。
function withLocks(dir, fn, i = 0) {
  if (i === files.length) return fn()
  const lock = path.join(dir, files[i] + '.lock')
  const fd = fs.openSync(lock, 'wx')
  try {
    return withLocks(dir, fn, i + 1)
  } finally {
    const mine = fs.fstatSync(fd, { bigint: true })
    fs.closeSync(fd)
    const current = fs.lstatSync(lock, { bigint: true, throwIfNoEntry: false })
    if (current?.ino === mine.ino && current.dev === mine.dev) fs.unlinkSync(lock)
  }
}

function install(dir, temp, before, after) {
  const undo = []
  try {
    for (const name of [PACKED, REF, LOG]) {
      if (matches(before[name], after[name])) continue
      const target = path.join(dir, name)
      const backup = path.join(temp, 'saved-' + undo.length)
      if (!after[name]) {
        fs.renameSync(target, backup)
      } else {
        if (before[name]) fs.copyFileSync(target, backup)
        fs.renameSync(path.join(temp, '.git', name), target)
      }
      undo.push(() => before[name] ? fs.renameSync(backup, target) : fs.unlinkSync(target))
    }
  } catch (err) {
    // 在同一把锁内处理文件系统错误。若无法恢复，必须保留原始文件供核对。
    try { for (const restore of undo.reverse()) restore() }
    catch { throw Object.assign(new Error('草稿写入中断，请核对保留目录 ' + temp), { retained: temp }) }
    throw err
  }
}

// 仅在草稿第二父含有暂存改动时才进入此分支。临时索引安装失败、Git 合并
// 改写内容或磁盘检出发生转换，都不能视为已核实两版，更不能接着删除。
async function applyStaged(ex, plan, args) {
  const { oid, parents: [base, index, extra] } = plan
  const file = await guard.indexPath(ex)
  let verify
  try {
    const result = await guard.withLockedIndex(ex, async env => {
      const current = (await git(ex, ['write-tree'], { env })).trim()
      const [headTree, baseTree, stagedTree] = (await git(ex,
        ['rev-parse', 'HEAD^{tree}', base + '^{tree}', index + '^{tree}'])).trim().split(/\s+/)
      if (current !== headTree || current !== baseTree || !(await ex.runSafe(['diff', '--quiet', '--'], { env })).ok) {
        throw new Error('当前暂存区、工作区或基准版本有变化，无法安全放回两版。请先保存当前改动并核对原分支。')
      }
      const [work, baseFiles, staged, other] = await Promise.all(
        [oid, base, index, extra].map(tree => tree ? guard.treeEntries(ex, tree) : new Map()))
      const changed = (a, b, p) => a.get(p)?.oid !== b.get(p)?.oid || a.get(p)?.mode !== b.get(p)?.mode
      const affected = new Set([...baseFiles.keys(), ...work.keys(), ...staged.keys()])
      const paths = [...affected].filter(p => changed(baseFiles, work, p) || changed(baseFiles, staged, p))
      // 外部路径草稿可能夹带未选文件的暂存记录。混合范围无法区分时不写入。
      if (!/\[gsp-[a-f0-9]{32}\]$/.test(plan.subject) && paths.length > 1 &&
          paths.some(p => !changed(work, staged, p) || !changed(baseFiles, work, p)) &&
          paths.some(p => changed(work, staged, p))) {
        throw new Error('无法确认这条草稿的暂存范围，可能包含未选文件。请在草稿详情中核对两个版本。')
      }
      for (const [p, entry] of other) {
        if (affected.has(p)) throw new Error('未跟踪文件与暂存路径重合，请检查草稿：' + p)
        work.set(p, entry)
        paths.push(p)
      }
      const r = await ex.runSafe(args, { env })
      if (!r.ok) return r
      if ((await git(ex, ['write-tree'], { env })).trim() !== stagedTree) throw new Error('放回后的暂存版本与草稿不符。')
      const indexHash = digest(fs.readFileSync(env.GIT_INDEX_FILE))
      verify = (location = file) => {
        if (digest(fs.readFileSync(location)) !== indexHash) throw new Error('放回后的暂存区又有变化。')
        for (const p of paths) {
          const entry = work.get(p)
          if (guard.checkFile(ex.cwd, p)) {
            const name = path.join(ex.cwd, p)
            const link = fs.lstatSync(name).isSymbolicLink()
            const data = link ? fs.readlinkSync(name, { encoding: 'buffer' }) : fs.readFileSync(name)
            const hash = createHash(oid.length === 64 ? 'sha256' : 'sha1').update('blob ' + data.length + '\0').update(data).digest('hex')
            if (entry?.oid === hash && link === (entry.mode === '120000')) continue
          } else if (!entry) continue
          throw new Error('无法核实放回后的工作版：' + p)
        }
      }
      verify(env.GIT_INDEX_FILE)
      return r
    })
    if (result.ok) verify()
    return { ...result, verify }
  } catch (err) {
    return { ok: false, code: 'stash-apply', error: { code: 1, plain: err.message } }
  }
}

async function dropStash(ex, plan, verify) {
  let temp, installed = false
  try {
    const [common, objects, format] = (await git(ex,
      ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-path', 'objects', '--show-ref-format'])).split(/\r?\n/)
    check(format === 'files' && path.isAbsolute(common) && path.isAbsolute(objects))
    const dir = fs.realpathSync.native(common)
    for (const name of ['refs', 'logs', 'logs/refs']) check(fs.lstatSync(path.join(dir, name)).isDirectory())
    const current = () => digest(generation(path.join(dir, LOG)).version + plan.ref) === plan.stashId
    if (!current()) throw new Error(STALE)
    const before = Object.fromEntries(files.map(name => [name, bytes(path.join(dir, name))]))
    check(before[LOG] && tip(before[REF], before[PACKED]) === rows(before[LOG], plan.oid.length).at(-1)?.oid)

    // 原库始终只读，直到 Git 在私有库完成 drop 且所有结果核验通过。
    temp = fs.mkdtempSync(path.join(dir, 'gsp-stash-'))
    const scratch = path.join(temp, '.git')
    const env = { GIT_DIR: scratch, GIT_COMMON_DIR: scratch, GIT_WORK_TREE: temp,
      GIT_INDEX_FILE: path.join(scratch, 'index'), GIT_OBJECT_DIRECTORY: path.join(scratch, 'objects') }
    await git(ex, ['init', '-q', '--template=', '--ref-format=files',
      '--object-format=' + (plan.oid.length === 64 ? 'sha256' : 'sha1')], { cwd: temp, env })
    for (const name of files) {
      if (!before[name]) continue
      const copy = path.join(scratch, name)
      fs.mkdirSync(path.dirname(copy), { recursive: true })
      fs.copyFileSync(path.join(dir, name), copy, fs.constants.COPYFILE_EXCL)
      check(matches(before[name], bytes(copy)))
    }
    await git(ex, ['-c', 'core.hooksPath=' + path.join(scratch, 'hooks'), 'stash', 'drop', plan.ref],
      { cwd: temp, env: { ...env, GIT_OBJECT_DIRECTORY: objects } })
    const after = Object.fromEntries(files.map(name => [name, bytes(path.join(scratch, name))]))
    verifyDrop(before, after, plan)
    withLocks(dir, () => {
      if (!current() || files.some(name => !matches(before[name], bytes(path.join(dir, name))))) throw new Error(STALE)
      // 在最后一次条目核对之后，检查放回的文件及真实索引是否仍在。
      if (verify) {
        try { verify() } catch (err) { throw Object.assign(err, { changed: true }) }
      }
      install(dir, temp, before, after)
      installed = true
      pendingDrops.get(ex)?.delete(draftKey(plan))
    })
    return { ok: true }
  } catch (err) {
    if (installed) return { ok: true, stderr: '草稿已删除，无法释放锁。请检查 Git 状态。' + err.message }
    if (err.changed) return { ok: false, code: 'stash-changed', error: { plain: err.message, code: 1 } }
    if (err.retained) temp = null
    const busy = err.code === 'EEXIST' && err.path?.endsWith('.lock')
    const plain = busy ? '草稿箱正在操作，请刷新后重试。' : err.message === STALE || err.retained ? err.message : UNSAFE
    return { ok: false, code: busy ? 'stash-busy' : err.message === STALE ? 'stale-stash' : 'stash-write',
      error: { plain, raw: err.message, code: 1 } }
  } finally {
    if (temp) {
      try { fs.rmSync(temp, { recursive: true, force: true }) } catch { /* 不应重做已完成的删除 */ }
    }
  }
}

module.exports = { listStashes, applyStaged, markApplied, dropStash, STALE }
