'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const guard = require('./write-guard.cjs')
const { prepareRetention, verifyFile } = require('./prune.cjs')

// Git 已在私有目录完成检出转换，格式 2 则是未经转换的 blob。
// prepared 中 null 表示历史单文件还原需要移走该文件，绝不调用 rm 或 unlink。
async function install(ex, { root, present }, prepared, point, readRecoveries) {
  const paths = [...prepared.keys()]
  const buffer = Buffer.allocUnsafe(64 * 1024)
  const moved = new Map()
  const installed = new Set()
  const originals = new Map()
  const targets = new Map()
  let dir

  function check(file, expected) {
    const stat = fs.lstatSync(file, { bigint: true })
    let actual
    if (stat.isSymbolicLink()) {
      const link = fs.readlinkSync(file, { encoding: 'buffer' })
      const oid = createHash(expected?.oid.length === 40 ? 'sha1' : 'sha256')
        .update('blob ' + link.length + '\0').update(link).digest('hex')
      if (expected && (expected.mode !== '120000' || oid !== expected.oid)) throw new Error('链接内容发生变化')
      actual = { mode: '120000', dev: stat.dev, ino: stat.ino, oid, link }
    } else {
      actual = verifyFile(file, expected, buffer)
    }
    if (expected?.ino !== undefined && (actual.dev !== expected.dev || actual.ino !== expected.ino)) {
      throw new Error('文件已被更换')
    }
    return actual
  }

  function receipt(affected = []) {
    const conflicts = new Set(affected)
    return {
      directory: moved.size ? dir : undefined, recoveryId: point?.id,
      affected, completed: [...installed], isolated: Object.fromEntries(moved),
      pending: paths.filter(p => !installed.has(p) && !conflicts.has(p)),
    }
  }

  function stop(affected, err) {
    // 只在尚未安装且原路径空缺时尝试补回。保留槽始终存在，旧句柄可能在回执后写入。
    for (const p of affected) {
      const slot = moved.get(p)
      if (!slot || installed.has(p)) continue
      try {
        if (!guard.checkFile(root, p) && fs.lstatSync(slot).isFile()) fs.linkSync(slot, path.join(root, p))
      } catch { /* 排他补回失败时，原件仍在编号槽中 */ }
    }
    const writeback = receipt(affected)
    const message = [
      '文件写回中断，已停止后续操作。' + err.message,
      '冲突或无法核对：' + affected.map(p => moved.has(p) ? p + '（保留位置 ' + moved.get(p) + '）' : p).join('、'),
      '已写回或移走：' + (writeback.completed.join('、') || '无'),
      '尚未处理：' + (writeback.pending.join('、') || '无'),
      '请停止编辑，核对原路径' + (moved.size ? '和保留目录 ' + dir + '（按 manifest.json 查编号）' : '') +
        '，将各版本分别复制到仓库外。原稿和暂存版可从保险箱取回（' + point?.id + '）。',
    ].join('\n')
    throw Object.assign(new Error(message), { writeback })
  }

  function verify() {
    const affected = []
    let reason
    for (const p of installed) {
      try {
        if (moved.has(p)) check(moved.get(p), originals.get(p))
        if (guard.checkFile(root, p) !== targets.has(p)) throw new Error('写回后路径状态改变')
        if (targets.has(p)) check(path.join(root, p), targets.get(p))
      } catch (err) {
        affected.push(p)
        reason ||= err
      }
    }
    if (reason) stop(affected, reason)
  }

  let entries
  try {
    const saved = await prepareRetention(ex, root, [...present], point, readRecoveries, 'write-')
    dir = saved.dir
    entries = saved.entries
  } catch (err) { stop(paths, err) }

  // 原来缺失的路径不得因保护期间出现同名文件而自动升级为可覆盖的路径。
  for (const [p, source] of prepared) {
    try {
      if (entries.has(p) !== present.has(p) || guard.checkFile(root, p) !== present.has(p)) {
        throw new Error('备份前后文件存在状态改变')
      }
      if (present.has(p)) originals.set(p, check(path.join(root, p), entries.get(p)))
      if (source) targets.set(p, check(source))
    } catch (err) { stop([p], err) }
  }

  const slots = new Map([...present].map((p, i) => [p, path.join(dir, String(i))]))
  for (const [p, source] of prepared) {
    const file = path.join(root, p)
    try {
      if (present.has(p)) {
        const slot = slots.get(p)
        fs.writeFileSync(slot, 'pending ' + point.id, { flag: 'wx' })
        if (!guard.checkFile(root, p)) throw new Error('原文件已消失')
        fs.renameSync(file, slot)
        moved.set(p, slot)
        check(slot, originals.get(p))
      }
      if (guard.checkFile(root, p)) throw new Error('原路径已被重新创建')
      if (source) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        if (guard.checkFile(root, p)) throw new Error('写回位置已被占用')
        // link/symlink 排他创建。跨卷或不支持硬链接时安全中止，绝不退回覆盖式 rename。
        const target = targets.get(p)
        if (target.link) {
          fs.symlinkSync(target.link, file)
          targets.set(p, check(file, { mode: target.mode, oid: target.oid }))
        } else fs.linkSync(source, file)
      }
      installed.add(p)
    } catch (err) { stop([p], err) }
  }
  verify()
  return { verify, receipt }
}

module.exports = { install }
