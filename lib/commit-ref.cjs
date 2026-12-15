'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const { checkOperation, currentHead, git, indexPath, withLockedIndex } = require('./write-guard.cjs')
const { gitDirPath } = require('./storage-names.cjs')

async function branchOf(ex) {
  const sym = await ex.runSafe(['symbolic-ref', '-q', 'HEAD'])
  if (!sym.ok && sym.error?.code === 1) return null
  const ref = sym.stdout?.replace(/\r?\n$/, '')
  if (!sym.ok || !/^refs\/heads\/[^\0-\x20\x7f\ufffd]+$/.test(ref)) throw new Error('无法确认当前分支。')
  return ref
}

// 同一仓库的关联工作树共用分支，但 HEAD、索引及进行中的操作都属于各自的工作树。
async function location(ex) {
  const [branch, head, dir, index, root] = await Promise.all([
    branchOf(ex), currentHead(ex), gitDirPath(ex), indexPath(ex), git(ex, ['rev-parse', '--show-toplevel']),
  ])
  if (!branch || !dir || path.relative(ex.cwd, root.replace(/\r?\n$/, ''))) throw new Error('请切换到本地分支后重新生成存档方案。')
  return { branch, head, dir, index, root: root.replace(/\r?\n$/, '') }
}

function matches(a, b) {
  return ['branch', 'head', 'dir', 'index', 'root'].every(key => a[key] === b[key])
}

async function checkTarget(ex, target) {
  if (!matches(await location(ex), target)) throw new Error('工作树、分支或当前版本已变化，请重新检查。')
  checkOperation(target.dir)
}

// 引用事务在 prepare 成功后一直持锁，直到收到 commit 或 abort。
// 写入时显式指定完整分支、禁止解引用、比较旧 OID。即使 HEAD 漂移也不可能改写另一分支。
// 同步时只 verify HEAD（连同它指向的分支），锁内再次确认分支身份，直至真实索引替换完成。
async function transaction(ex, target, { env, hash, reason }, apply) {
  const input = new PassThrough()
  const args = ['update-ref', '--stdin']
  let command = 'verify HEAD ' + target.head
  if (hash) {
    const old = target.head || '0'.repeat(hash.length)
    command = ['update', target.branch, hash, old].join(' ')
    args.push('--no-deref', '-m', reason)
  }
  input.write('start\n' + command + '\nprepare\n')
  let reply = ''
  let task, failure
  const result = await ex.runSafe(args, {
    env, input,
    onStdout(chunk) {
      reply += chunk.toString('ascii')
      if (task || !reply.endsWith('prepare: ok\n')) return
      task = checkTarget(ex, target).then(apply).then(
        () => input.end(hash ? 'commit\n' : 'abort\n'),
        error => { failure = error; input.end('abort\n') },
      )
    },
  })
  await task
  if (failure) throw failure
  if (!result.ok) throw result.error
  if (!task || !reply.endsWith(hash ? 'commit: ok\n' : 'abort: ok\n')) throw new Error('无法确认 Git 引用事务结果。')
}

async function config(ex, key, bool = false) {
  const result = await ex.runSafe(['config', ...(bool ? ['--bool'] : []), '--get', key])
  if (result.ok) return result.stdout.trim()
  if (result.error.code !== 1) throw result.error
}

// commit-tree 只创建不可变对象。按 git commit -m 的顺序运行钩子并保留签名、说明清理和拒绝语义。
// 每次提交使用独立的说明目录，避免覆盖用户的 COMMIT_EDITMSG。
async function publish(ex, target, message, opts) {
  const dir = fs.mkdtempSync(path.join(target.dir, 'gsp-message-'))
  try {
    return await createCommit(ex, target, message, opts, dir)
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 不能因清理失败丢失已提交的回执。 */ }
  }
}

async function createCommit(ex, target, message, opts, dir) {
  const { amend, reuse, verify } = opts
  const [ident, cleanup, sign] = await Promise.all([
    amend ? git(ex, ['cat-file', 'commit', target.head]) : ex.run(['var', 'GIT_AUTHOR_IDENT']).then(r => r.stdout),
    config(ex, 'commit.cleanup'), config(ex, 'commit.gpgSign', true),
  ])
  const header = ident.split('\n\n', 1)[0]
  const author = /^(.*) <([^>]*)> (\d+ [+-]\d+)$/.exec(amend
    ? header.match(/^author (.*)$/m)?.[1] || '' : ident.trim())
  if (!author) throw new Error('无法确认提交作者。')
  const parent = amend ? target.parent : target.head
  if (amend && (header.match(/^parent .+$/gm) || []).join('\n') !== (parent ? 'parent ' + parent : '')) {
    throw new Error('无法确认原提交的父链，请核对提交历史。')
  }
  const env = {
    GIT_INDEX_FILE: opts.env.GIT_INDEX_FILE, GIT_EDITOR: ':',
    GIT_AUTHOR_NAME: author[1], GIT_AUTHOR_EMAIL: author[2], GIT_AUTHOR_DATE: '@' + author[3],
  }
  const hook = (name, ...args) => ['hook', 'run', '--ignore-missing', name, ...(args.length ? ['--', ...args] : [])]
  const file = path.join(dir, 'COMMIT_EDITMSG')
  if (cleanup && !['default', 'strip', 'whitespace', 'verbatim', 'scissors'].includes(cleanup)) {
    throw new Error('无法识别 Git 的 commit.cleanup 配置。')
  }
  await ex.run(hook('pre-commit'), { env })
  const clean = async (input, strip) => cleanup === 'verbatim' ? input
    : (await ex.run(['stripspace', ...(strip ? ['-s'] : [])], { input })).stdout
  const initial = reuse ? ident.slice(ident.indexOf('\n\n') + 2) : message + '\n'
  fs.writeFileSync(file, await clean(initial), { flag: 'wx' })
  await ex.run(hook('prepare-commit-msg', file, ...(reuse ? ['commit', 'HEAD'] : ['message'])), { env })
  await ex.run(hook('commit-msg', file), { env })
  const input = await clean(fs.readFileSync(file, 'utf8'), cleanup === 'strip')
  if (!input || input.includes('\0')) throw new Error('提交说明为空或包含无效字符。')
  const tree = (await git(ex, ['write-tree'], opts)).trim()
  if (tree !== target.tree) {
    throw Object.assign(new Error('Git 钩子改动了已审阅的提交树，请核对后重新生成方案。'), { changedTree: tree })
  }
  verify?.()
  const args = ['commit-tree', target.tree]
  if (parent) args.push('-p', parent)
  if (sign === 'true') args.push('-S')
  const hash = (await ex.run(args, { env, input })).stdout.trim()
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)) throw new Error('无法确认本组提交对象。')
  const object = await git(ex, ['cat-file', 'commit', hash], { env: { GIT_NO_REPLACE_OBJECTS: '1' } })
  const actual = object.split('\n\n', 1)[0].match(/^(?:tree|parent) .+$/gm)
  if (actual?.join('\n') !== 'tree ' + tree + (parent ? '\nparent ' + parent : '')) {
    throw new Error('提交对象的树或父链与预期不符。')
  }
  const reason = (amend ? 'commit (amend): ' : target.head ? 'commit: ' : 'commit (initial): ') + input.split('\n')[0]
  const mapping = path.join(dir, 'rewrite')
  if (amend) fs.writeFileSync(mapping, target.head + ' ' + hash + '\n', { flag: 'wx' })
  await transaction(ex, target, { hash, reason, env }, verify)
  // 和 git commit 一样，发布后的通知钩子失败不能撤销成功的引用更新。
  await ex.runSafe(hook('post-commit'), { env })
  if (amend) await ex.runSafe(['hook', 'run', '--ignore-missing', '--to-stdin=' + mapping, 'post-rewrite', '--', 'amend'], { env })
  return hash
}

// 快存、并入和读档新建在原索引锁内完成。发布后用第二次引用事务保护真实索引替换。
// 只有锁内的 HEAD、工作树、私有索引仍匹配，才把这次提交的索引交还给用户。
async function withCommitIndex(ex, target, fn) {
  let receipt
  try {
    return await withLockedIndex(ex, async env => {
      await checkTarget(ex, target)
      return fn(env)
    }, async (out, env, install) => {
      receipt = out
      await transaction(ex, { ...target, head: out.hash }, { env }, async () => {
        if ((await git(ex, ['write-tree'], { env })).trim() !== target.tree) {
          throw new Error('提交后私有索引发生了变化。')
        }
        checkOperation(target.dir)
        install()
      })
    })
  } catch (error) {
    if (!receipt) throw error
    throw Object.assign(new Error('已提交到 ' + target.branch + '（' + receipt.hash +
      '），暂存区同步未能确认。请核对分支与暂存内容，勿重复提交。' + error.message), {
      ...receipt, ok: false, committed: true, code: 'committed-unsynced', branch: target.branch,
    })
  }
}

module.exports = { branchOf, location, matches, checkTarget, publish, transaction, withCommitIndex }
