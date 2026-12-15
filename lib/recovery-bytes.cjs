'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const guard = require('./write-guard.cjs')

function blobHash({ oid, size }) {
  return createHash(oid.length === 64 ? 'sha256' : 'sha1').update('blob ' + size + '\0')
}

// 即使原文等于 HEAD，检出也可能展开 ident、换行或编码。此时仍需可直接回读的副本。
async function mayConvert(ex, entries) {
  if (!entries.size) return false
  const crlf = await guard.git(ex, ['config', '--default', 'false', '--get', 'core.autocrlf'])
  if (!/^(false|no|off|0|input)$/i.test(crlf.trim())) return true
  const attrs = await guard.git(ex, ['check-attr', '-z', '--stdin', '--all'], {
    input: [...entries.keys()].join('\0') + '\0',
  })
  return attrs.split('\0').some((s, i) => i % 3 === 1 && /^(ident|filter|working-tree-encoding|text|eol|crlf)$/.test(s))
}

// 工作树的范围沿用从真实索引开始的 add -A。只改临时索引中发生转换的条目。
async function capture(ex, tree, opts) {
  const entries = await guard.treeEntries(ex, tree, opts)
  const changes = []
  let batch = [], length = 0
  async function flush() {
    if (!batch.length) return
    const hashes = (await guard.git(ex, ['hash-object', '-w', '--no-filters', '--', ...batch])).trim().split(/\s+/)
    if (hashes.length !== batch.length) throw new Error('未能完整读取磁盘文件。')
    for (const [i, p] of batch.entries()) {
      const entry = entries.get(p)
      const oid = hashes[i]
      if (oid.length !== entry.oid.length || !/^[a-f0-9]+$/.test(oid)) throw new Error('无效的文件对象：' + p)
      // core.symlinks=false 时索引中的链接可能是磁盘上的普通文件。
      if (oid !== entry.oid || entry.mode === '120000') {
        if (entry.mode === '120000') entry.mode = '100644'
        entry.oid = oid
        changes.push(entry.mode + ' ' + oid + '\t' + p + '\0')
      }
    }
    batch = []
    length = 0
  }
  for (const [p, entry] of entries) {
    if (!guard.checkFile(ex.cwd, p)) throw new Error('备份期间文件消失：' + p)
    const file = path.join(ex.cwd, p)
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink()) {
      const link = fs.readlinkSync(file, { encoding: 'buffer' })
      if (entry.mode !== '120000' || entry.size !== link.length || blobHash(entry).update(link).digest('hex') !== entry.oid) {
        throw new Error('无法确认链接内容：' + p)
      }
      continue
    }
    entry.size = stat.size
    // 预留 Windows 参数引用及命令前缀的长度，不为每个文件启动 Git。
    if (length + p.length > 16000) await flush()
    batch.push(p)
    length += p.length + 3
  }
  await flush()
  let rawTree = tree
  if (changes.length) {
    await guard.git(ex, ['update-index', '-z', '--index-info'], { ...opts, input: changes.join('') })
    rawTree = (await guard.git(ex, ['write-tree'], opts)).trim()
    const saved = await guard.treeEntries(ex, rawTree, opts)
    if (saved.size !== entries.size) throw new Error('原始文件清单不完整。')
    for (const [p, entry] of entries) {
      const got = saved.get(p)
      if (got?.oid !== entry.oid || got.mode !== entry.mode || got.size !== entry.size) {
        throw new Error('原始文件对象不一致：' + p)
      }
    }
  }
  return rawTree
}

// ls-tree -l 只能检查对象头。逐块校验 cat-file 返回的完整 blob（含空文件），
// 还原时先在私有目录中准备全部文件，任何对象缺失或损坏都不能写回一半。
async function readBlobs(ex, entries, dir) {
  const rows = [...entries.values()]
  if (!rows.length) return
  let i = 0, header, offset = 0, hash, fd
  function consume(chunk) {
    while (chunk.length) {
      const entry = rows[i]
      if (!entry) throw new Error('恢复对象数量不一致。')
      if (!header) {
        header = Buffer.from(entry.oid + ' blob ' + entry.size + '\n')
        hash = blobHash(entry)
        if (dir) fd = fs.openSync(path.join(dir, String(i)), 'wx', entry.mode === '100755' ? 0o777 : 0o666)
      }
      if (offset < header.length) {
        const n = Math.min(header.length - offset, chunk.length)
        if (!header.subarray(offset, offset + n).equals(chunk.subarray(0, n))) throw new Error('无法回读恢复对象：' + entry.oid)
        offset += n
        chunk = chunk.subarray(n)
      } else if (offset < header.length + entry.size) {
        const data = chunk.subarray(0, header.length + entry.size - offset)
        hash.update(data)
        if (dir) fs.writeFileSync(fd, data)
        offset += data.length
        chunk = chunk.subarray(data.length)
      } else {
        if (chunk[0] !== 10 || hash.digest('hex') !== entry.oid) throw new Error('恢复对象内容损坏：' + entry.oid)
        if (dir) {
          fs.closeSync(fd)
          fd = undefined
          if (entry.mode === '120000') {
            const file = path.join(dir, String(i))
            const link = fs.readFileSync(file)
            fs.unlinkSync(file)
            fs.symlinkSync(link, file)
          }
        }
        i++
        header = null
        offset = 0
        chunk = chunk.subarray(1)
      }
    }
  }
  try {
    await guard.git(ex, ['--no-replace-objects', 'cat-file', '--batch'], {
      input: rows.map(e => e.oid + '\n').join(''), onStdout: consume,
    })
    if (i !== rows.length) throw new Error('恢复对象数据不完整。')
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

// format 2 的证据以引用保护的提交为准。第一个父仍是 HEAD（如有），
// 独立暂存提交的位置不变，只有字节不同时才在末尾追加原始树父提交。
async function evidence(ex, point) {
  if (point.format !== 2 || point.kind !== 'tree' || !point.rawTree || !point.indexTree ||
      await guard.resolveCommit(ex, point.ref) !== point.commit) {
    throw new Error('无法验证恢复点引用或原始文件记录，请检查保险箱。')
  }
  const line = await guard.git(ex, ['--no-replace-objects', 'log', '-1', '--format=%T %P', point.commit])
  const [tree, ...parents] = line.trim().split(/\s+/)
  if (tree !== point.tree || !parents.length || (point.head && point.head !== parents[0])) {
    throw new Error('恢复点的工作树或父提交不匹配。')
  }
  const separate = point.rawTree !== tree
  const trees = (await guard.git(ex, ['--no-replace-objects', 'rev-parse', ...parents.map(p => p + '^{tree}')])).trim().split(/\s+/)
  if (separate && trees.pop() !== point.rawTree) throw new Error('恢复点的原始文件树不匹配。')
  if (trees.length !== (point.head && trees[0] !== point.indexTree ? 2 : 1) || trees.at(-1) !== point.indexTree) {
    throw new Error('恢复点的暂存版本不完整，已取消还原。')
  }
  return guard.treeEntries(ex, point.rawTree, { env: { GIT_NO_REPLACE_OBJECTS: '1' } })
}

// 仅映射已完成回读的私有文件。工作树写回统一由 restore-write 的排他安装处理。
function prepared(entries, dir) {
  return new Map([...entries.keys()].map((p, i) => [p, path.join(dir, String(i))]))
}

module.exports = { capture, mayConvert, evidence, readBlobs, prepared }
