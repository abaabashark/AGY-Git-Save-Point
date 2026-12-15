'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const guard = require('./write-guard.cjs')
const bytes = require('./recovery-bytes.cjs')
const { gitDirPath } = require('./storage-names.cjs')

// 使用与 rawTree 相同的无过滤 blob ID。即使长度和时间戳没有变化也读取全文。
function verifyFile(file, entry, buffer) {
  const stat = fs.lstatSync(file, { bigint: true })
  if (!stat.isFile() || entry?.mode === '120000') throw new Error('文件类型发生变化或路径是链接')
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const opened = fs.fstatSync(fd, { bigint: true })
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error('文件已被替换')
    const size = entry ? entry.size : Number(opened.size)
    const hash = createHash(entry?.oid.length === 40 ? 'sha1' : 'sha256')
    hash.update('blob ' + size + '\0')
    let length = 0
    while (length <= size) {
      const n = fs.readSync(fd, buffer)
      if (!n) break
      hash.update(buffer.subarray(0, n))
      length += n
    }
    const oid = hash.digest('hex')
    if (length !== size || (entry && oid !== entry.oid)) throw new Error('文件内容与备份不同')
    return { dev: opened.dev, ino: opened.ino, size, oid }
  } finally {
    fs.closeSync(fd)
  }
}

// 清理与写回共用同一套可回读的原文、登记和持久目录检查。
async function prepareRetention(ex, root, paths, point, readRecoveries, prefix) {
  if (!point) throw new Error('没有可验证的保护点')
  const entries = await bytes.evidence(ex, point)
  const protectedFiles = paths.map(p => {
    const entry = entries.get(p)
    if (!entry) throw new Error('备份中缺少原始文件：' + p)
    return entry
  })
  await bytes.readBlobs(ex, protectedFiles)
  const gitDir = await gitDirPath(ex)
  if (!gitDir) throw new Error('无法定位 Git 管理目录')
  const saved = readRecoveries(gitDir).findLast(item => item.id === point.id)
  if (!saved || ['ref', 'format', 'kind', 'commit', 'tree', 'rawTree', 'indexTree', 'head'].some(k => saved[k] !== point[k])) {
    throw new Error('无法确认保险箱中的备份记录，已停止操作。')
  }
  const parent = path.join(gitDir, 'git-save-point')
  if (!fs.lstatSync(parent).isDirectory()) throw new Error('无法确认清理保留目录')
  const rel = path.relative(fs.realpathSync(root), fs.realpathSync(parent))
  const first = rel.split(path.sep)[0]
  if (!path.isAbsolute(rel) && first !== '..' && first !== '.git') throw new Error('保留目录位于工作区内')
  const dir = fs.mkdtempSync(path.join(parent, prefix))
  const manifest = {
    root, recoveryId: point.id, ref: point.ref, rawTree: point.rawTree,
    files: paths.map((p, i) => ({ path: p, slot: String(i), ...entries.get(p) })),
  }
  // 在第一次移动之前落盘。即使进程退出，仍可按编号查到原路径和备份。
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', flush: true })
  return { dir, entries }
}

// 每次操作独立保留实际移走的对象。已打开的写句柄在 rename 后仍能写，
// 即使最终复核通过也不能 unlink。目录不属于还原临时目录，插件不自动回收。
async function createCleanup(ex, plan, point, readRecoveries) {
  const { root, remove } = plan
  const moved = new Map()
  const buffer = Buffer.allocUnsafe(64 * 1024)
  let dir, entries

  function receipt(affected = []) {
    const failed = new Set(affected)
    return {
      directory: dir, total: remove.length, affected,
      completed: remove.filter(p => moved.has(p) && !failed.has(p)),
      pending: remove.filter(p => !moved.has(p) && !failed.has(p)),
      isolated: Object.fromEntries(moved),
    }
  }

  function stop(paths, err) {
    // 只在原路径仍空缺时补回普通文件。link 是排他的，不能用 rename 覆盖新建同名文件。
    for (const p of paths) {
      const slot = moved.get(p)
      if (!slot) continue
      try {
        if (!guard.checkFile(root, p) && fs.lstatSync(slot).isFile()) fs.linkSync(slot, path.join(root, p))
      } catch { /* 原路径被占用、链接不受支持等情况，隔离原件仍在 */ }
    }
    const cleanup = receipt(paths)
    const locations = paths.map(p => moved.has(p) ? p + '（保留位置 ' + moved.get(p) + '）' : p)
    const message = [
      '清理未完成，已停止后续操作。' + err.message,
      '受影响的路径：' + locations.join('、') + '。已完成 ' + cleanup.completed.length + '/' + remove.length + ' 项，待处理 ' + cleanup.pending.length + ' 项。',
      cleanup.completed.length ? '已移入保留目录：' + cleanup.completed.join('、') : '',
      cleanup.pending.length ? '尚未处理：' + cleanup.pending.join('、') : '',
      '目标文件已写回。请先停止编辑，核对原路径' + (moved.size ? '和保留目录 ' + dir + '（按 manifest.json 查编号）' : '') +
        '，把需要的版本复制到仓库外，勿覆盖同名文件。请先核对 .gitignore，再决定是否重试或从保险箱取回原稿' +
        (point ? '（' + point.id + '）' : '') + '。',
    ].filter(Boolean).join('\n')
    throw Object.assign(new Error(message), { cleanup })
  }

  try {
    const retained = await prepareRetention(ex, root, remove, point, readRecoveries, 'prune-')
    dir = retained.dir
    entries = retained.entries
  } catch (err) {
    stop(remove, err)
  }

  function verifyMoved(p, slot) {
    const stat = verifyFile(slot, entries.get(p), buffer)
    if (guard.checkFile(root, p)) throw new Error('原路径已被重新创建')
    return stat
  }

  function move(p, i) {
    try {
      const source = path.join(root, p)
      const slot = path.join(dir, String(i))
      if (!guard.checkFile(root, p)) throw new Error('待清理文件已不在原路径')
      const original = verifyFile(source, entries.get(p), buffer)
      // 预留普通文件，避免竞争中把整个目录搬走。跨卷或占用直接失败，不退化为复制后删除。
      fs.writeFileSync(slot, 'pending ' + point.id, { flag: 'wx' })
      if (!guard.checkFile(root, p)) throw new Error('清理前文件已被移走')
      fs.renameSync(source, slot)
      moved.set(p, slot)
      const actual = verifyMoved(p, slot)
      if (actual.dev !== original.dev || actual.ino !== original.ino) throw new Error('清理时文件已被替换')
    } catch (err) {
      stop([p], err)
    }
  }

  function verify(start = 0) {
    const affected = []
    let reason
    for (let i = start; i < moved.size; i++) {
      const p = remove[i]
      try { verifyMoved(p, moved.get(p)) } catch (err) {
        reason ||= err
        affected.push(p)
      }
    }
    if (affected.length) stop(affected, reason)
  }
  return { move, verify, receipt }
}

module.exports = { createCleanup, prepareRetention, verifyFile }
