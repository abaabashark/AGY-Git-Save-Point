'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { checkOperation, git, inventory, pathsZ, validPath, withLockedIndex } = require('./write-guard.cjs')
const { parseNameStatusZ } = require('./git-model.cjs')
const { scanTree } = require('./safety-scan.cjs')
const refs = require('./commit-ref.cjs')
const { withPreviewIndex } = require('./save-plan.cjs')

// 审阅和执行都从本轮安检的索引副本识别配对，不接受 AI 传入的旧路径。
async function attachRenames(ex, groups, opts, reviewed = []) {
  const raw = await git(ex, ['diff', '-M', '--name-status', '-z', '--diff-filter=R', '--cached', '--'], opts)
  const renames = parseNameStatusZ(raw)
  const owners = new Map()
  for (const group of groups) {
    for (const p of group.paths) owners.set(p, group)
  }
  for (const group of reviewed) {
    const previous = new Map((group.renames || []).map(pair => [pair.path, pair.renameFrom]))
    for (const p of group.paths) {
      if (owners.has(p) && previous.get(p) !== renames.get(p)?.renameFrom) {
        throw new Error('重命名关系已变化，请重新检查存档方案：' + p)
      }
    }
  }
  for (const [path, { renameFrom }] of renames) {
    const group = owners.get(path)
    if (!group) continue
    if (!validPath(renameFrom)) throw new Error('无法确认重命名前的文件路径：' + path)
    if (owners.has(renameFrom) && owners.get(renameFrom) !== group) {
      throw new Error('一次重命名不能拆到两组，请放在同一组：' + renameFrom + ' → ' + path)
    }
    group.renames ||= []
    group.renames.push({ path, renameFrom })
  }
}

async function changed(ex, opts, tree, paths = []) {
  const args = ['--literal-pathspecs', 'diff', '--cached', '--no-renames', '--name-only', '-z']
  if (tree) args.push(tree)
  return pathsZ(await git(ex, [...args, '--', ...paths], opts))
}

function checkScope(names, selected) {
  for (const name of names) {
    if (!selected.has(name)) throw new Error('操作会影响未选择的文件：' + name)
  }
}

function groupScope(group) {
  return new Set([...group.paths, ...(group.renames || []).map(pair => pair.renameFrom)])
}

async function stageGroup(ex, group, opts) {
  // 字面匹配只对接收文件名的命令生效。私有索引会传给钩子，不能附带这个设置。
  await ex.run(['--literal-pathspecs', 'add', '-A', '--', ...group.paths], opts)
  // 旧名可能已被另一个未跟踪文件占用。仅从独立索引移除旧项。
  const removed = (group.renames || []).map(pair => pair.renameFrom).filter(p => !group.paths.includes(p))
  if (removed.length) await git(ex, ['--literal-pathspecs', 'rm', '--cached', '-f', '--', ...removed], opts)
}

const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')

async function versionOf(ex, group, opts) {
  const entries = await git(ex, ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...groupScope(group)], opts)
  return digest(entries)
}

// 每组分别绑定索引和工作区版本，使用户能只勾选部分组；不相关的外部暂存不影响审阅。
// 执行前在临时对象目录按所选顺序重建每笔候选树，全部安检通过后才允许建立恢复点。
async function previewGroups(ex, groups, { draft, reviewed, previous, id } = {}) {
  return withPreviewIndex(ex, async opts => {
    const [target, conflicts, files] = await Promise.all([
      refs.location(ex), git(ex, ['ls-files', '-u', '-z'], opts), inventory(ex),
    ])
    const { head } = target
    if (conflicts) throw new Error('请先解决所有冲突。')
    if (files.root !== target.root || (previous && !refs.matches(previous, target))) {
      throw new Error('仓库、分支或当前版本已变化，请重新生成存档方案。')
    }
    try {
      await attachRenames(ex, groups, opts, reviewed)
    } catch (error) {
      throw Object.assign(error, { code: 'rename-check' })
    }
    const steps = new Map()
    const warnings = []
    for (const group of groups) {
      for (const p of group.paths) files.inspect(p)
      steps.set(group.paths.join('\0'), { index: await versionOf(ex, group, opts) })
    }
    // 丢弃副本中的 stat 缓存，避免同时间戳、同长度的新内容未被读取。
    fs.rmSync(opts.env.GIT_INDEX_FILE, { force: true })
    await git(ex, ['read-tree', head || '--empty'], opts)
    let base = head
    for (const group of groups) {
      const key = group.paths.join('\0')
      const step = steps.get(key)
      await stageGroup(ex, group, opts)
      step.content = await versionOf(ex, group, opts)
      step.base = base
      step.tree = (await git(ex, ['write-tree'], opts)).trim()
      base = step.tree
      if (draft) continue
      const before = previous?.steps.get(key)
      // 只勾选部分组时基树可以不同；本组路径的版本始终必须一致。
      if (previous && (before?.index !== step.index || before?.content !== step.content ||
          (before.base === step.base && before.tree !== step.tree))) {
        throw new Error('分组、暂存版本或文件内容已变化，请重新生成存档方案。')
      }
      const scan = await scanTree(ex, step.base, step.tree, opts)
      checkScope(scan.paths, groupScope(group))
      for (const warning of scan.warnings) {
        if (files.tracked.has(warning.path)) warning.tracked = true
        warnings.push(warning)
      }
    }
    const token = digest([target, id, groups, [...steps], warnings])
    return { ...target, steps, token, warnings, safe: warnings.length === 0 }
  })
}

// 提交完成后才锁定真索引。在锁内从最新版本起步，只同步本组已提交路径；
// 其他进程已再次暂存这些路径时，保留对方的内容，绝不回填旧快照。
async function syncIndex(ex, group, selected, indexTree, target, reviewed, privateIndex) {
  await refs.transaction(ex, target, privateIndex, () => withLockedIndex(ex, async env => {
    await refs.checkTarget(ex, target)
    const opts = { env }
    if (await versionOf(ex, group, opts) !== reviewed.index ||
        (await changed(ex, opts, indexTree, [...groupScope(group)])).size) {
      throw new Error('所选文件的暂存版本已变化，已保留新的暂存内容。')
    }
    const update = await changed(ex, opts, target.head, [...selected])
    if (update.size) {
      checkScope(update, selected)
      const before = (await git(ex, ['write-tree'], opts)).trim()
      await git(ex, ['--literal-pathspecs', 'restore', '--staged', '--source=' + target.head, '--', ...update], opts)
      // 目录和文件互换时，即使是字面路径，Git 也可能移除父项或子项。
      checkScope(await changed(ex, opts, before), selected)
      if ((await changed(ex, opts, target.head, [...selected])).size) throw new Error('暂存同步结果不符。')
    }
    checkOperation(target.dir)
    return { ok: true }
  }))
}

// 每一笔的父提交只能是审阅起点或上一步实际写入的对象，不从可能变化的 HEAD 猜测。
async function commitGroup(ex, group, recovery, head, preview) {
  const files = await inventory(ex)
  for (const p of group.paths) files.inspect(p)
  const scope = groupScope(group)
  const reviewed = preview.steps.get(group.paths.join('\0'))
  const { branch, dir, index, root } = preview
  const target = { branch, dir, index, root, head, tree: reviewed.tree }
  await refs.checkTarget(ex, target)
  const tmp = fs.mkdtempSync(path.join(dir, 'gsp-commit-'))
  const opts = { env: { GIT_INDEX_FILE: path.join(tmp, 'index') } }
  try {
    await git(ex, ['read-tree', head || '--empty'], opts)
    await stageGroup(ex, group, opts)
    const tree = (await git(ex, ['write-tree'], opts)).trim()
    if (tree !== reviewed.tree) throw new Error('本组文件内容已变化，请重新检查存档方案。')
    const selected = await changed(ex, opts, head)
    checkScope(selected, scope)
    if (!selected.size) return null
    if ((await changed(ex, opts, recovery.tree, group.paths)).size) {
      throw new Error('保护点建立后，所选文件已变化，请重新检查。')
    }
    if (fs.existsSync(index + '.lock') || await versionOf(ex, group) !== reviewed.index ||
        (await changed(ex, undefined, recovery.indexTree, [...scope])).size) {
      throw new Error('暂存区正在使用或所选文件的暂存版本已变化，请重新检查。')
    }
    await refs.checkTarget(ex, target)
    const hash = await refs.publish(ex, target, group.message, opts)
    const result = { hash, branch, paths: [...selected] }
    try {
      await syncIndex(ex, group, selected, recovery.indexTree, { ...target, head: hash }, reviewed, opts)
      return { ...result, synced: true }
    } catch (error) {
      return { ...result, synced: false, error: '本组已提交，未同步暂存区。请先核对分支和暂存内容，仅重试剩余组。' + error.message }
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 清理失败不能让下一次重复提交。 */ }
  }
}

module.exports = { previewGroups, commitGroup }
