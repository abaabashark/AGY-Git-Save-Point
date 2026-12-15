'use strict'

const fs = require('node:fs')
const path = require('node:path')

const namespace = 'git-save-point'
const previousNamespace = 'git-guard'
const historyRefs = [`--exclude=refs/${namespace}/*`, `--exclude=refs/${previousNamespace}/*`, '--exclude=refs/stash', '--all']

// 关联工作树的 .git 是文件。配置、恢复点清单和操作标记都属于各自的管理目录。
async function gitDirPath(ex) {
  const r = await ex.runSafe(['rev-parse', '--absolute-git-dir'])
  const dir = r.ok && r.stdout.replace(/\r?\n$/, '')
  return dir && path.isAbsolute(dir) && !dir.includes('\ufffd') ? dir : null
}

// Read existing repository data until the first write creates the current file.
function metadataPath(dir, kind, forRead = false) {
  const current = path.join(dir, `${namespace}-${kind}.json`)
  if (forRead && !fs.existsSync(current)) return path.join(dir, `${previousNamespace}-${kind}.json`)
  return current
}

module.exports = { gitDirPath, metadataPath, historyRefs }
