'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// Git Save Point · Layer 3 —— 双模式语义映射层 (intent.cjs)
//
// 职责（且仅职责）：
//   1. classifyIntent：把用户口语（"保存当前进度"）映射为结构化动作。
//   2. buildPlan：把动作编译成两模式等价的命令计划（steps + 可读 scripts）。
//   3. isDangerous / executePlan：高危动作白话解释 → 二次确认 → 先建恢复点再执行。
//   4. 恢复点簿记：用临时 GIT_INDEX_FILE + write-tree + commit-tree 把工作区
//      （含未跟踪文件）拍成快照，存进 refs/git-save-point/recoveries/<id>。
//      —— 不动工作区、不动用户暂存区、不污染 refs/stash、不怕 git gc。
//   5. initRepo：未初始化仓库一键引导（init + 生成 .gitignore）。
//
// 不做：状态读取（repository）、UI（client.js）、HTTP（index.js）。
// 本文件所有 git 调用都经 executor（git-exec 层）数组参数安全拼接，不经 shell。
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')
const { randomBytes, createHash } = require('node:crypto')
const guard = require('./write-guard.cjs')
const bytes = require('./recovery-bytes.cjs')
const { createCleanup } = require('./prune.cjs')
const restoreWrite = require('./restore-write.cjs')
const savePlan = require('./save-plan.cjs')
const refs = require('./commit-ref.cjs')
const { parseNumstatZ, parseNameStatusZ } = require('./git-model.cjs')

// ── 自然语言动作目录（供 UI 渲染按钮/标签，与 buildPlan 一一对应）────────────
// label/hint 走自然语言模式；gitLabel 是命令模式下等价的专业术语。
const NL_ACTIONS = {
  save:        { id: 'save',        label: '保存当前进度（存档）',       gitLabel: 'Commit',            hint: '优先保存已暂存内容，暂存区为空时保存全部改动' },
  revert:      { id: 'revert',      label: '撤销刚才的修改（回档）',     gitLabel: 'Checkout / Restore', hint: '把文件恢复到上一次存档时的样子' },
  branch:      { id: 'branch',      label: '创建实验分支（开副本）',     gitLabel: 'Branch (new)',       hint: '复制当前进度到新分支，随便折腾不影响主线' },
  sync:        { id: 'sync',        label: '同步到远程仓库（上传/拉取）', gitLabel: 'Pull + Push',        hint: '先拉取远程更新，再上传你的存档' },
  stash:       { id: 'stash',       label: '暂存当前草稿',               gitLabel: 'Stash push',         hint: '把没写完的修改先收起来，稍后可再取出' },
  discard:     { id: 'discard',     label: '丢弃选中修改',               gitLabel: 'Restore (discard)',  hint: '选中文件的未存档修改将被删除' },
  restore:     { id: 'restore',     label: '恢复选中文件',               gitLabel: 'Restore',            hint: '选中文件回到最近一次存档的样子' },
  unstage:     { id: 'unstage',     label: '取消暂存选中文件',           gitLabel: 'Unstage',            hint: '把文件移出待存档清单，修改内容保留' },
  stage:       { id: 'stage',       label: '加入存档清单',               gitLabel: 'Stage (add)',        hint: '把勾选的文件放进待存档清单（git add）' },
  rollback:    { id: 'rollback',    label: '读档',                       gitLabel: 'Checkout <hash> -- .', hint: '把文件恢复到所选版本，保留已有存档' },
  rollbackSave:{ id: 'rollbackSave',label: '读档并新建存档',             gitLabel: 'Checkout + Commit',  hint: '把文件恢复到所选版本，再将结果记为一条新存档' },
  switchBranch:{ id: 'switchBranch',label: '切换世界线（切分支）',       gitLabel: 'Checkout branch',    hint: '切到另一个分支继续工作' },
  merge:       { id: 'merge',       label: '把副本合并进来',             gitLabel: 'Merge',              hint: '把另一个分支的修改合并到当前分支' },
  branchDelete:{ id: 'branchDelete',label: '删除废弃分支',               gitLabel: 'Branch -d / -D',     hint: '删掉不再需要的分支（未合并的分支会拦截）' },
  stashPop:    { id: 'stashPop',    label: '取回草稿',                   gitLabel: 'Stash pop',          hint: '把草稿箱里的修改取回工作区' },
  stashApply:  { id: 'stashApply',  label: '取回草稿（保留备份）',       gitLabel: 'Stash apply',        hint: '取回草稿，同时保留草稿箱里的备份' },
  stashDrop:   { id: 'stashDrop',   label: '清理这条草稿',               gitLabel: 'Stash drop',         hint: '删除草稿箱里的这条记录（改动不取回）' },
  resetHard:   { id: 'resetHard',   label: '硬回档（危险）',             gitLabel: 'Reset --hard',       hint: '把仓库硬生生拉回某次存档，未存档修改全部丢失' },
  clean:       { id: 'clean',       label: '清理新增文件（危险）',       gitLabel: 'Clean -fd',          hint: '删除所有没被存档过的新文件/目录' },
  setIdentity: { id: 'setIdentity', label: '设置提交身份',               gitLabel: 'Config user.*',      hint: '告诉 Git 存档时署谁的名字和邮箱' },
  push:        { id: 'push',        label: '上传存档到远程仓库',         gitLabel: 'Push',               hint: '把本地存档上传到远程' },
  pull:        { id: 'pull',        label: '拉取远程更新',               gitLabel: 'Pull',               hint: '把远程的新存档拉到本地' },
  setRemote:   { id: 'setRemote',   label: '绑定远程仓库',               gitLabel: 'Remote add / set-url', hint: '给本地仓库指定一个上传/拉取的目标地址' },
}

// ── 命令模式教学目录：每个动作的真实命令 + 一句话白话教学 ─────────────────────
const GIT_TUTOR = {
  save:        { cmd: 'git commit -m <说明>', teach: '优先提交暂存区的内容。暂存区为空时先运行 git add -A 纳入全部改动。' },
  revert:      { cmd: 'git --literal-pathspecs restore --source=HEAD --staged --worktree -- <文件>', teach: '将所选文件的暂存版和工作区内容一起恢复到最近存档' },
  branch:      { cmd: 'git checkout -b <分支名>', teach: '从当前位置创建并切换到新分支，原分支保持不动' },
  sync:        { cmd: 'git pull --rebase && git push', teach: 'pull 先取回远程更新并变基，push 把你的存档上传' },
  stash:       { cmd: 'git stash push -u -m <说明>', teach: 'stash 把全部未存档修改打包收起；-u 连新文件一起收' },
  discard:     { cmd: 'git restore -- <文件>', teach: 'restore 丢弃工作区里未存档的修改（高危，插件会先建恢复点）' },
  restore:     { cmd: 'git --literal-pathspecs restore --source=HEAD --staged --worktree -- <文件>', teach: '将所选文件的暂存版和工作区内容一起恢复到最近存档' },
  unstage:     { cmd: 'git reset -- <文件>', teach: '只移出待存档清单，工作区内容不变' },
  stage:       { cmd: 'git add -- <文件>', teach: '把勾选的文件放进待存档清单，之后 save 只会提交清单里的内容' },
  rollback:    { cmd: 'git read-tree <存档> && git checkout-index -a --prefix=<temp>/', teach: '通过临时索引检出并逐个安全写回目标文件，只清理读档前列出的多余文件，保留已有暂存内容' },
  rollbackSave:{ cmd: 'git read-tree <存档> && git checkout-index -a --prefix=<temp>/ && git commit', teach: '核对写回结果后使用临时索引提交目标版本，已有存档都会保留' },
  switchBranch:{ cmd: 'git checkout <分支名>', teach: 'checkout 切分支＝换一条世界线；工作区改动会被带过去或阻止切换' },
  merge:       { cmd: 'git merge <分支名>', teach: 'merge 把另一条分支的提交并入当前分支，冲突时需要手动选内容' },
  branchDelete:{ cmd: 'git branch -d <分支名>', teach: '-d 只删已合并的分支（安全）；-D 强制删除未合并分支（高危）' },
  stashPop:    { cmd: 'git stash pop <条目>', teach: 'pop 取回草稿并从草稿箱删除该条记录' },
  stashApply:  { cmd: 'git stash apply <条目>', teach: 'apply 取回草稿但保留草稿箱记录，可反复取' },
  stashDrop:   { cmd: 'git stash drop <条目>', teach: 'drop 只删草稿记录，不再取回' },
  resetHard:   { cmd: 'git reset --hard <存档>', teach: '--hard 会同时改历史、暂存区和文件，未存档内容直接消失' },
  clean:       { cmd: 'git clean -fd', teach: 'clean 删除所有未跟踪文件，git 无法找回（插件会先拍快照）' },
  setIdentity: { cmd: 'git config user.name <名字> && git config user.email <邮箱>', teach: '配置写进 .git/config，只影响当前仓库' },
  push:        { cmd: 'git push', teach: 'push 把本地存档上传到远程仓库' },
  pull:        { cmd: 'git pull --rebase', teach: 'pull 拉取远程更新并变基到本地存档之后' },
  setRemote:   { cmd: 'git remote add origin <地址>', teach: 'remote 给仓库记下远端地址；之后 push/pull 就知道该传到哪' },
}

// ── 高危规则（白话后果 + 更稳的替代做法）──────────────────────────────────────
const DANGER_RULES = [
  {
    key: 'discard',
    actions: ['revert', 'discard', 'restore'],
    level: 'high',
    why: '这将丢弃未存档的修改，文件会回到上一次存档时的样子，被丢弃的内容无法直接找回。',
    advice: '插件会先自动创建一个隐藏的安全回退点（快照）；如果反悔了，可从"误操作恢复"里找回。',
  },
  {
    key: 'rollback',
    actions: ['rollback', 'rollbackSave'],
    level: 'medium',
    why: '工作区会被替换成那次存档的内容；在那之后新写的代码会从工作区消失（历史提交仍在，可撤销）。',
    advice: '插件会先给当前进度拍一张快照，并可从"误操作恢复"里一步找回。',
  },
  {
    key: 'force-push',
    actions: ['push', 'sync'],
    when: input => input && input.force,
    level: 'high',
    why: '强制上传会用本地历史覆盖远程仓库，可能抹掉别人（或你在别处）推送的提交。',
    advice: '建议先"同步到远程仓库"（pull --rebase 再 push）；确要强推时插件会改用更安全的 --force-with-lease。',
  },
  {
    key: 'stash-drop', actions: ['stashDrop'], level: 'high',
    why: '删除草稿不会放回改动，删除后无法从草稿箱找回。',
    advice: '需要保留改动时，请先放回项目或保留备份放回。',
  },
  {
    key: 'reset-hard',
    actions: ['resetHard'],
    level: 'high',
    why: '硬回档会同时改写分支指针、暂存区和文件，未存档的修改会立刻消失。',
    advice: '也可以用「读档」恢复文件并保留已有存档。插件会先拍快照。',
  },
  {
    key: 'clean',
    actions: ['clean'],
    level: 'high',
    why: '这会删除所有没被存档过的新文件（包括你刚写、还没保存进历史的代码），git 无法找回。',
    advice: '插件会先拍快照；更稳的做法是先把要保留的新文件"加入存档清单"。',
  },
  {
    key: 'branch-delete',
    actions: ['branchDelete'],
    when: input => input && input.force,
    level: 'high',
    why: '强制删除未合并的分支会把那条世界线上独有的存档一起丢掉。',
    advice: '先用 -d（安全删除）：只有已合并的分支才会被删；确要强删时插件会先拍快照。',
  },
]

/** 高危判定：返回 {level, why, advice, key} 或 null（安全）。*/
function isDangerous(action, input) {
  for (const rule of DANGER_RULES) {
    if (!rule.actions.includes(action)) continue
    if (rule.when && !rule.when(input)) continue
    return { level: rule.level, why: rule.why, advice: rule.advice, key: rule.key }
  }
  return null
}

// ── classifyIntent：口语 → {action, params} | null ───────────────────────────
// 超出单一固定 Git 动作、需要智能判断/筛选/改 .gitignore 的复合指令 → 交由 AI 助手处理，
// 避免忽略后半句（如"存个档，并排除一些不需要的内容"不能盲目 git add -A）。
const COMPLEX_INTENT_RE = /排除|忽略|过滤|不要提交|别提交|不要存|别存|只存部分|只提交部分|挑选|剔除|清理不需要|\.gitignore|\b(?:exclude|ignore|filter|skip|without|omit|selective|split|squash|rebase|cherry-pick)\b/i

const INTENT_RULES = [
  { action: 'stashPop',      test: /取回|找回|恢复.*草稿|草稿.*(取回|恢复|找)|stash\s*pop/i },
  { action: 'stash',         test: /暂存.*草稿|草稿|收起来|搁置|\bstash\b/i },
  { action: 'save',          test: /保存|(?<!暂)存(?:一个?|个|下|一下)?档|(?<!暂)存一下|提交|\bcommit\b|\bsave\b/i },
  { action: 'revert',        test: /撤销|回退|回档|恢复|还原|\brevert\b|\bundo\b|\brestore\b/i },
  { action: 'switchBranch',  test: /切换|切到|换分支|\bswitch\b|\bcheckout\b/i },
  { action: 'merge',         test: /合并|合入|\bmerge\b/i },
  { action: 'branch',        test: /分支|副本|开(?:一个?|个)?新档|\b(?:new|create)\s+branch\b|\bbranch\b/i },
  { action: 'sync',          test: /同步|上传|推送|拉取|\bpull\b|\bpush\b|\bsync\b/i },
]

function classifyIntent(text) {
  const s = String(text == null ? '' : text).trim()
  if (!s) return null
  if (COMPLEX_INTENT_RE.test(s)) {
    return { action: 'delegateAI', complex: true, params: { text: s } }
  }
  for (const rule of INTENT_RULES) {
    if (rule.test.test(s)) {
      const params = {}
      if (['branch', 'switchBranch', 'merge'].includes(rule.action)) {
        const cleaned = s.replace(/[。，,！!？?"'「」『』]/g, ' ').trim()
        const named = /(?:叫做|叫|名为|\bcalled\b|\bnamed\b)\s*(\S+)/i.exec(cleaned)
        const target = /(?:切换到|切到|切换分支到?|(?:分支|副本|合入|合并)\s+|\b(?:branch|switch|checkout|merge)\s+)\s*(\S+)(?:\s+分支)?$/i.exec(cleaned)
        const cand = named?.[1] || target?.[1]
        if (cand && !/^(branch|switch|checkout|merge|new|create|分支)$/i.test(cand)) {
          params.branchName = cand
        }
      } else if (rule.action === 'save') {
        const mm = /(?:叫|说明[是为：:]?|备注[是为：:]?|[：:])\s*(.+)$/.exec(s)
        if (mm && mm[1] && mm[1].trim()) params.message = mm[1].trim()
      }
      return { action: rule.action, params }
    }
  }
  return null
}

// ── buildPlan：动作 → 命令计划 ────────────────────────────────────────────────
// plan = { action, ok:true, title, titleGit, scripts:[cmdline], steps:[{args,display}],
//          paths?, input, confirm?, danger?, destructive? }
// scripts 是给人看的整行命令；steps 是给 executor 的参数数组（安全拼接用）。
// ok:false 时返回 { action, ok:false, error, missing:[字段], title, titleGit }，
// 由调用方（UI）据此打开"补参数"卡片，而不是当场报错。

function displayOf(args) {
  // 参数数组 → 展示行。含空格/中文的路径加引号，保证复制到终端也能跑。
  return 'git ' + args.map(a => (/[\s\x80-\uffff]/.test(a) ? JSON.stringify(a) : a)).join(' ')
    .replace(/\s+--\s+/g, ' -- ')
}

function quoteIfNeeded(v) {
  return /[\s\x80-\uffff]/.test(v) ? JSON.stringify(v) : v
}

function defaultSaveMessage() {
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  return `保存当前进度（${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}）`
}

const BRANCH_ACTIONS = ['branch', 'switchBranch', 'merge', 'branchDelete']
const HASH_RE = /^[0-9a-f]{4,40}$/i
// 远程地址：https / ssh / git@host:path / 本地路径（含 Windows 盘符）都算合法
const REMOTE_URL_RE = /^(https?:\/\/|ssh:\/\/|git:\/\/|file:\/\/|git@[^:]+:|[A-Za-z]:[\\/]|\/|[^\s]+\/)[^\s]+$/

function need(action, error, missing, titleOverride) {
  const meta = NL_ACTIONS[action] || {}
  return {
    action, ok: false, error, missing,
    title: titleOverride || meta.label || String(action),
    titleGit: meta.gitLabel || String(action),
  }
}

/** 生成计划时顺带把 danger 一起算好：UI 与 executePlan 用同一份白话解释。*/
function withDanger(plan, input) {
  const danger = isDangerous(plan.action, input || {})
  if (danger) { plan.danger = danger; plan.destructive = true }
  return plan
}

/** 用快照信息把"选中路径"分成 tracked / untracked 两组（UI 生成计划用）。
 *  snap.entries 里 state==='untracked' 或 untracked===true 视为未跟踪。*/
function splitPaths(paths, snap, recreated) {
  const entries = (snap && snap.entries) || []
  const untrackedSet = new Set(entries.filter(e => e && (e.untracked || e.state === 'untracked')).map(e => e.path))
  const tracked = []
  const untracked = []
  for (const p of paths) {
    if (untrackedSet.has(p) && !recreated?.has(p)) untracked.push(p)
    else tracked.push(p)
  }
  return { tracked, untracked }
}

/** 未跟踪文件不能用 git restore：计划里改用内部删除步骤（先拍快照再删）。*/
function removeStep(p) {
  return { args: ['__rm__', p], display: `rm -f ${quoteIfNeeded(p)}`, internal: 'rm', path: p }
}

function restoreStep(p, discard = false, head = 'HEAD', recreated = false) {
  const args = ['--literal-pathspecs', 'restore', ...(discard ? [] : ['--source=' + head, '--staged', '--worktree']), '--', p]
  const display = displayOf(args).replace('--source=' + head, '--source=HEAD')
  if (recreated) return { args, display: display + '  # 覆盖删除后重建的同名文件', recreated: p }
  return { args, display }
}

/** 获取真实上游；只有强推和首次同步需要查询远端引用。 */
async function probeUpstream(ex, snap, input = {}, action = 'sync') {
  const source = snap?.branch
  if (!source || snap.detached || snap.emptyRepo) return { error: 'need-branch' }
  const result = await ex.runSafe(['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', 'refs/heads/' + source])
  if (!result.ok || !result.stdout.includes('\0')) return { error: 'unknown-target' }
  const [name, upstreamRef] = result.stdout.trim().split('\0')
  if (name && !upstreamRef?.startsWith('refs/heads/')) return { error: 'unknown-target' }
  const remote = name || 'origin'
  const configured = !!name
  const upstreamBranch = configured ? upstreamRef.slice('refs/heads/'.length) : source
  const branch = input.branchName ?? upstreamBranch
  const info = { checked: true, configured, remote, branch, remoteHasBranch: null }
  const destination = snap.remotes?.find(r => r.name === remote)
  if (!destination || remote.startsWith('-')) return { ...info, error: configured ? 'unknown-target' : 'need-remote' }
  if (input.branchName !== undefined && (typeof branch !== 'string' || !branch || await branchError(ex, branch))) {
    return { ...info, error: 'invalid-branch-name' }
  }
  const ref = 'refs/heads/' + branch
  let endpoint = remote
  if (input.force) {
    // ls-remote 默认读 fetch 地址。强推必须核对实际 push 地址，不向多个目的地推送。
    const urls = await ex.runSafe(['remote', 'get-url', '--push', '--all', remote])
    const push = urls.ok && urls.stdout.trim()
    if (!push || /[\r\n]/.test(push) || push.startsWith('-')) return { ...info, error: 'unknown-target' }
    endpoint = push
    info.pushId = createHash('sha256').update(push).digest('hex')
  } else if ((configured && branch === upstreamBranch) || action === 'push') return info
  const listed = await ex.runSafe(['ls-remote', '--heads', endpoint, ref], {
    env: { GIT_TERMINAL_PROMPT: '0' },
  })
  if (!listed.ok) return input.force || configured ? { ...info, error: 'unknown-target' } : info
  const row = listed.stdout.split('\n').find(line => line.split('\t')[1] === ref)
  info.remoteHasBranch = !!row
  if (input.force) {
    const oid = row ? row.split('\t')[0] : ''
    if ((row && !OID.test(oid)) || (!row && listed.stdout.trim())) return { ...info, error: 'unknown-target' }
    info.expectedOid = oid // 空值是显式租约：仅允许创建原本不存在的引用。
  }
  return info
}

// --branch 可能把 @{-1} 展开为上次检出的分支。只允许原样通过校验的名称。
async function branchError(ex, name) {
  const check = await ex.runSafe(['check-ref-format', '--branch', name])
  if (!check.ok) return check.error?.raw || check.error?.plain || '无法验证分支名：' + name
  if (check.stdout.replace(/\r?\n$/, '') !== name) return '请输入实际分支名，不能使用分支简写：' + name
}

const STASH_ACTIONS = ['stashApply', 'stashPop', 'stashDrop']
const activeStashes = new Set()
const incompleteStashes = new WeakMap()
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const STASH_REF = /^stash@\{(0|[1-9]\d*)\}$/
const { listStashes, applyStaged, markApplied, dropStash, STALE: STALE_STASH } = require('./stash.cjs')

// reflog 的说明可以不同于提交标题。同一对象再次入栈时也要核对用户看到的条目。
async function stashTarget(ex, { ref = 'stash@{0}', oid, subject, stashId }) {
  const match = typeof ref === 'string' && STASH_REF.exec(ref)
  if (!match) return { error: 'bad-ref', plain: '草稿编号不合法。' }
  try {
    const items = await listStashes(ex)
    const item = items[Number(match[1])]
    if (item?.ref !== ref || !OID.test(item.oid) || (oid !== undefined && oid !== item.oid) ||
        (subject !== undefined && subject !== item.subject) || (stashId !== undefined && stashId !== item.stashId) ||
        (!stashId && items.some(row => row !== item && row.oid === item.oid && row.subject === item.subject))) {
      return { error: 'stale-stash', plain: STALE_STASH }
    }
    return { ref, oid: item.oid, subject: item.subject, stashId: item.stashId, parents: item.parents, dropOnly: item.dropOnly }
  } catch (err) {
    return { error: err.message === STALE_STASH ? 'stale-stash' : 'stash-read', plain: err.message }
  }
}

async function buildActionPlan(ex, action, input = {}, snap = {}) {
  if (STASH_ACTIONS.includes(action)) {
    const target = await stashTarget(ex, input)
    if (target.error) return { ...need(action, target.error, ['ref']), message: target.plain }
    if (target.dropOnly && action !== 'stashDrop') {
      return { ...need(action, 'stash-applied', ['ref']), message: '改动已放回。请核对草稿，仅重新确认删除。' }
    }
    try {
      const staged = guard.pathsZ(await guard.git(ex, ['diff', '--no-renames', '--name-only', '-z',
        target.oid + '^1', target.oid + '^2', '--']))
      input = { ...target, staged: [...staged] }
    } catch (err) {
      return { ...need(action, 'stash-read', ['ref']), message: '无法核对草稿的暂存版本。' + err.message }
    }
  }
  if (action === 'stash') {
    // 确认时复用预演的编号；同名、同秒或同内容的外部草稿不能当作本次产物。
    const stashToken = /^[a-f0-9]{32}$/.test(input.stashToken) ? input.stashToken : randomBytes(16).toString('hex')
    input = { ...input, stashToken }
  }
  if (action === 'sync' || action === 'push') snap = { ...snap, upstream: await probeUpstream(ex, snap, input, action) }
  const plan = action === 'save' ? { action, ok: true } : buildPlan(action, input, snap)
  if (plan.ok && BRANCH_ACTIONS.includes(action)) {
    const message = await branchError(ex, plan.branchName)
    if (message) return { ...need(action, 'invalid-branch-name', ['branchName']), message }
  }
  if (plan.ok && action === 'rollbackSave') {
    try {
      return await reviewRollback(ex, plan)
    } catch (err) {
      return { action, ok: false, error: err.code || 'save-check', message: err.message }
    }
  }
  if (plan.ok && isSave(plan)) {
    try {
      const save = await savePlan.previewSave(ex, saveOptions(plan))
      // 快存脚本与安检使用同一份范围，不能根据更早的快照决定是否 add。
      const checked = action === 'save'
        ? buildPlan(action, input, { summary: { staged: save.scope === 'staged' ? save.paths.length : 0 } })
        : plan
      return { ...checked, save, paths: save.paths, scope: save.scope, token: save.token }
    } catch (err) {
      return { action, ok: false, error: 'save-check', message: err.message }
    }
  }
  return plan
}

// 读档的目标提交不是新提交的父节点。分别绑定审阅时的工作树、分支起点和历史树。
async function reviewRollback(ex, plan) {
  const location = await refs.location(ex)
  const revision = await guard.resolveCommit(ex, plan.hash)
  const tree = (await guard.git(ex, ['rev-parse', '--verify', revision + '^{tree}'])).trim()
  const target = { ...location, revision, tree }
  const token = createHash('sha256').update(JSON.stringify(['rollbackSave', target])).digest('hex')
  // 旧面板可能只回传预览命令。让这份预览也随分支、起点和目标变化。
  const scripts = [...plan.scripts]
  scripts[scripts.length - 1] += '  # ' + target.branch + ' ' + token
  return { ...plan, commitTarget: target, token, scripts }
}

function isSave(plan) {
  return plan.action === 'save' || (plan.action === 'switchBranch' && plan.mode === 'save')
}

function saveOptions(plan) {
  return plan.action === 'switchBranch' ? { all: true, target: ['switch', plan.branchName] } : {}
}

function buildPlan(action, input = {}, snap = {}) {
  const summary = (snap && snap.summary) || {}
  const aheadBehind = (snap && snap.aheadBehind) || { behind: 0, ahead: 0 }
  const staged = summary.staged || 0
  const allowDirs = ['stage', 'unstage', 'stash'].includes(action)
  const validSelection = p => guard.validPath(p) ||
    (allowDirs && typeof p === 'string' && (p === '.' || (p.endsWith('/') && guard.validPath(p.slice(0, -1)))))
  if ((allowDirs || ['revert', 'discard', 'restore'].includes(action)) && input.paths != null &&
      (!Array.isArray(input.paths) || !input.paths.every(validSelection))) {
    return need(action, 'bad-path', ['paths'], '无法安全识别文件路径')
  }
  // 暂存过的重命名已将旧路径移出索引。再次 add 仅更新新路径，以免误收同名新文件。
  const selected = new Set(Array.isArray(input.paths) ? input.paths : [])
  const withRenames = new Set(selected)
  for (const e of selected.size ? snap?.entries || [] : []) {
    if (!selected.has(e?.path)) continue
    if ((e.x === 'R' && ['unstage', 'restore', 'revert', 'stash'].includes(action)) ||
        (e.y === 'R' && ['stage', 'restore', 'revert', 'stash'].includes(action))) {
      if (!guard.validPath(e.renameFrom)) return need(action, 'bad-path', ['paths'], '无法安全识别重命名前的路径')
      withRenames.add(e.renameFrom)
    }
  }
  const pickPaths = (fallback = ['.']) => selected.size ? [...withRenames] : fallback
  // 丢弃/还原类的"不传路径"要展开成具体文件：git restore -- . 不会处理未跟踪文件，
  // 只给 '.' 会让用户以为"全部丢弃了"，新文件其实还在。
  const pickChanged = () => {
    if (input.paths && input.paths.length) return input.paths.map(String)
    const list = ((snap && snap.entries) || [])
      .filter(e => e && !e.ignored && e.state !== 'clean')
      .map(e => e.path)
    return [...new Set(list)]
  }
  // 从未发布过的分支（aheadBehind 为 null）推送时，Git 需要 -u 才能绑定远程分支。
  const publishBranch = (() => {
    if (!snap || snap.aheadBehind !== null || snap.detached || !snap.branch || input.force) return null
    const origin = Array.isArray(snap.remotes) && snap.remotes.some(r => r && r.name === 'origin')
    return origin ? String(snap.branch) : null
  })()
  const publishStep = branch => ({
    args: ['push', '-u', 'origin', branch],
    display: `git push -u origin ${quoteIfNeeded(branch)}`,
  })

  switch (action) {
    case 'save': {
      const message = (input.message && String(input.message).trim()) || defaultSaveMessage()
      const steps = []
      if (staged === 0) steps.push({ args: ['add', '-A'], display: 'git add -A' })
      steps.push({ args: ['commit', '-m', message], display: `git commit -m ${quoteIfNeeded(message)}` })
      return {
        action, ok: true, title: NL_ACTIONS.save.label, titleGit: NL_ACTIONS.save.gitLabel,
        steps, scripts: steps.map(s => s.display), message, destructive: false,
        paths: [], input,
      }
    }
    case 'revert':
    case 'restore': {
      const paths = pickPaths()
      const recreated = new Set((snap?.entries || []).filter(e => e?.x === 'D' && e.untracked && selected.has(e.path)).map(e => e.path))
      const { tracked, untracked } = splitPaths(paths, snap, recreated)
      const steps = []
      const scripts = []
      for (const p of tracked) {
        const s = restoreStep(p, false, 'HEAD', recreated.has(p))
        steps.push(s); scripts.push(s.display)
      }
      for (const p of untracked) {
        const s = removeStep(p)
        steps.push(s); scripts.push(s.display)
      }
      const label = paths.length === 1 ? `文件 ${paths[0]}` : `${paths.length} 个文件`
      const extra = untracked.length ? `（其中 ${untracked.length} 个是新建文件，会被直接删除）` : ''
      return {
        action, ok: true, title: NL_ACTIONS[action].label, titleGit: NL_ACTIONS[action].gitLabel,
        steps, scripts, destructive: true, paths, input,
        confirm: `${label}将恢复到上一次存档时的样子，未存档的修改会丢失${extra}。`,
      }
    }
    case 'discard': {
      const paths = pickChanged()
      if (!paths.length) return need(action, 'need-paths', ['paths'], '当前没有可丢弃的改动')
      const { tracked, untracked } = splitPaths(paths, snap)
      const steps = []
      const scripts = []
      for (const p of tracked) {
        const s = restoreStep(p, true)
        steps.push(s); scripts.push(s.display)
      }
      for (const p of untracked) {
        const s = removeStep(p)
        steps.push(s); scripts.push(s.display)
      }
      const label = paths.length === 1 ? paths[0] : paths.length + ' 个文件'
      const extra = untracked.length ? `（其中 ${untracked.length} 个是新建文件，会被直接删掉）` : ''
      return {
        action, ok: true, title: NL_ACTIONS.discard.label, titleGit: NL_ACTIONS.discard.gitLabel,
        steps, scripts, destructive: true, paths, input,
        confirm: `将丢弃 ${label} 的未存档修改${extra}。执行前会自动拍一张快照，反悔了能从这里找回。`,
      }
    }
    case 'unstage': {
      const paths = pickPaths()
      // 路径形式的 reset 只写索引，首笔提交前 Git 自动以空树为基准。
      const args = ['--literal-pathspecs', 'reset', '--', ...paths]
      const steps = [{ args, display: displayOf(args) }]
      return {
        action, ok: true, title: NL_ACTIONS.unstage.label, titleGit: NL_ACTIONS.unstage.gitLabel,
        steps, scripts: steps.map(s => s.display), destructive: false, paths, input,
      }
    }
    case 'stage': {
      const paths = pickPaths([])
      if (paths.length === 0) return need(action, 'need-paths', ['paths'], '选择要加入存档清单的文件')
      const args = ['add', '--', ...paths]
      const steps = [{ args, display: displayOf(paths.some(p => /[:*?\[]/.test(p)) ? ['--literal-pathspecs', ...args] : args) }]
      return {
        action, ok: true, title: NL_ACTIONS.stage.label, titleGit: NL_ACTIONS.stage.gitLabel,
        steps, scripts: steps.map(s => s.display), destructive: false, paths, input,
      }
    }
    case 'rollback':
    case 'rollbackSave': {
      // 历史回滚：把某次提交的完整文件树放回工作区（含删除该提交之后新增的文件），
      // 提交历史不动 —— 比 reset --hard 安全得多。
      const hash = input.hash && String(input.hash).trim()
      if (!hash || !HASH_RE.test(hash)) return need(action, 'need-hash', ['hash'])
      const steps = [
        { internal: 'checkoutTree', display: 'git read-tree ' + hash + ' && git checkout-index -a --prefix=<temp>/  # 独立索引' },
        { internal: 'prune', display: '清理读档前已列出且目标版本中不存在的文件' },
      ]
      if (action === 'rollbackSave') {
        const message = (input.message && String(input.message).trim()) || `从 ${hash.slice(0, 7)} 读档并新建存档`
        steps.push({ args: ['commit', '-m', message], display: `git commit -m ${quoteIfNeeded(message)}` })
      }
      return withDanger({
        action, ok: true, title: `${NL_ACTIONS[action].label}（${hash.slice(0, 7)}）`, titleGit: `checkout-index ${hash.slice(0, 7)}`,
        steps, scripts: steps.map(s => s.display), destructive: true, hash, paths: [], input,
        confirm: `读档会把文件恢复到存档 ${hash.slice(0, 7)}。未存档的修改会被覆盖，之后新增的文件会被清理。所有已有存档都会保留，这次读档也可以撤销。`,
      }, input)
    }
    case 'branch': {
      const name = input.branchName && String(input.branchName).trim()
      if (!name) return need(action, 'need-branch-name', ['branchName'])
      const fromHash = input.hash && HASH_RE.test(String(input.hash).trim()) ? String(input.hash).trim() : ''
      const args = fromHash ? ['checkout', '-b', name, fromHash] : ['checkout', '-b', name]
      const display = fromHash
        ? `git checkout -b ${quoteIfNeeded(name)} ${fromHash.slice(0, 7)}`
        : `git checkout -b ${quoteIfNeeded(name)}`
      const steps = [{ args, display }]
      return {
        action, ok: true, title: `${NL_ACTIONS.branch.label}（${name}）`,
        titleGit: fromHash ? `checkout -b ${name} ${fromHash.slice(0, 7)}` : `checkout -b ${name}`,
        steps, scripts: steps.map(s => s.display), branchName: name, destructive: false, paths: [], input,
      }
    }
    case 'switchBranch': {
      const name = input.branchName && String(input.branchName).trim()
      if (!name) return need(action, 'need-branch-name', ['branchName'])
      const mode = input.mode === 'stash' ? 'stash' : input.mode === 'save' ? 'save' : 'carry'
      const steps = []
      if (mode === 'stash') {
        const msg = `切换到 ${name} 前的自动草稿`
        steps.push({ args: ['stash', 'push', '-u', '-m', msg], display: `git stash push -u -m ${quoteIfNeeded(msg)}` })
      }
      if (mode === 'save') {
        steps.push({ args: ['add', '-A'], display: 'git add -A' })
        steps.push({ args: ['commit', '-m', `切换分支前自动存档（${name}）`], display: `git commit -m ${quoteIfNeeded(`切换分支前自动存档（${name}）`)}` })
      }
      steps.push({ args: ['checkout', name, '--'], display: `git checkout ${quoteIfNeeded(name)}` })
      return {
        action, ok: true, title: `切换到 ${name}`, titleGit: `checkout ${name}`,
        steps, scripts: steps.map(s => s.display), branchName: name, mode, destructive: false, paths: [], input,
        confirm: mode === 'carry'
          ? '工作区里的改动会被一起带到新分支（未存档的修改可能引发冲突）。更稳的做法是"先存档"或"自动收进草稿箱"。'
          : null,
      }
    }
    case 'merge': {
      const name = input.branchName && String(input.branchName).trim()
      if (!name) return need(action, 'need-branch-name', ['branchName'])
      const steps = [{ args: ['merge', name], display: `git merge ${quoteIfNeeded(name)}` }]
      return {
        action, ok: true, title: `把 ${name} 合并到当前分支`, titleGit: `merge ${name}`,
        steps, scripts: steps.map(s => s.display), branchName: name, destructive: false, paths: [], input,
        confirm: `会把「${name}」上的存档并入当前分支；如果两边改了同一处，会出现冲突（插件会白话标出冲突文件）。`,
      }
    }
    case 'branchDelete': {
      const name = input.branchName && String(input.branchName).trim()
      if (!name) return need(action, 'need-branch-name', ['branchName'])
      const force = !!input.force
      const steps = [{
        args: ['branch', force ? '-D' : '-d', name],
        display: `git branch ${force ? '-D' : '-d'} ${quoteIfNeeded(name)}`,
      }]
      return withDanger({
        action, ok: true, title: `删除分支 ${name}${force ? '（强制）' : ''}`, titleGit: `branch ${force ? '-D' : '-d'} ${name}`,
        steps, scripts: steps.map(s => s.display), branchName: name, force, destructive: force, paths: [], input,
        confirm: force
          ? `将强制删除分支「${name}」，这条分支上没合并的存档会一起消失。`
          : `将删除分支「${name}」；如果它还有没合并的存档，Git 会拒绝并提示你。`,
      }, { force })
    }
    case 'sync':
    case 'push': {
      const up = snap.upstream
      if (up?.error) return need(action, up.error, [up.error === 'need-remote' ? 'url' : 'branchName'])
      const source = snap.branch
      const remote = up?.remote || 'origin'
      const branchName = up?.branch || source
      const ref = 'refs/heads/' + branchName
      const head = snap.head?.hash
      const target = { remote, source, branchName, ref, head }
      const steps = []
      const add = (...args) => steps.push({ args, display: displayOf(args) })
      let firstPublish, confirm
      if (input.force) {
        if (!up?.checked || !OID.test(head) || !(up.expectedOid === '' || OID.test(up.expectedOid))) {
          return need(action, 'unknown-target', ['branchName'])
        }
        target.expectedOid = up.expectedOid
        add('push', '--force-with-lease=' + ref + ':' + up.expectedOid, '--no-follow-tags', remote, head + ':' + ref)
        confirm = `将用本地提交 ${head} 覆盖 ${remote} 的 ${ref}（${up.expectedOid || '尚不存在'}），远端独有的提交可能丢失。`
      } else if (up?.checked) {
        if (!snap.remotes?.some(r => r.name === remote)) return need(action, 'need-remote', ['url'])
        if (action === 'sync' && (up.remoteHasBranch ?? up.configured)) add('pull', '--rebase', remote, branchName)
        if (!up.configured) firstPublish = branchName
        const spec = !up.configured && source === branchName ? source : 'refs/heads/' + source + ':' + ref
        add('push', ...(firstPublish ? ['--set-upstream'] : []), remote, spec)
        confirm = steps.length > 1 ? `先拉取 ${remote}/${branchName} 的更新，再上传当前分支。`
          : firstPublish ? `首次发布到 ${remote}/${branchName} 并建立上游关联。` : `上传当前分支到 ${remote}/${branchName}。`
      } else if (publishBranch) {
        steps.push(publishStep(publishBranch))
        firstPublish = publishBranch
        confirm = `首次发布到 origin/${publishBranch}。`
      } else {
        // 只提供快照的同步调用方保留 Git 默认行为。宿主入口总是先解析上游。
        if (action === 'sync') {
          add('pull', '--rebase')
          if (aheadBehind.behind > 0) confirm = `远程仓库有 ${aheadBehind.behind} 个新提交，将先拉取再上传。`
        }
        add('push')
      }
      const scripts = steps.map(s => s.display)
      const previewId = createHash('sha256').update(JSON.stringify([
        snap.root, action, target, up?.pushId, snap.remotes?.find(r => r.name === remote)?.url, scripts,
      ])).digest('hex')
      return withDanger({
        action, ok: true, title: input.force ? '强制覆盖远程分支' : NL_ACTIONS[action].label,
        titleGit: input.force ? 'Push --force-with-lease' : steps.length > 1 ? 'Pull + Push' : 'Push',
        steps, scripts, destructive: false, paths: [], input, target, previewId, confirm, firstPublish,
      }, input)
    }
    case 'pull': {
      const steps = [{ args: ['pull', '--rebase'], display: 'git pull --rebase' }]
      return {
        action, ok: true, title: NL_ACTIONS.pull.label, titleGit: NL_ACTIONS.pull.gitLabel,
        steps, scripts: steps.map(s => s.display), destructive: false, paths: [], input,
      }
    }
    case 'stash': {
      const message = (input.message && String(input.message).trim()) || `Git Save Point 草稿（${new Date().toLocaleString('zh-CN')}）`
      const paths = pickPaths([])
      const token = input.stashToken || randomBytes(16).toString('hex')
      const note = input.stashToken ? message + ' [gsp-' + token + ']' : message
      const steps = paths.length
        ? [{
          args: ['stash', 'push', '-u', '-m', note, '--', ...paths],
          display: `git --literal-pathspecs stash push -u -m ${quoteIfNeeded(note)} -- ${paths.map(quoteIfNeeded).join(' ')}`,
          internal: 'stashPaths',
        }]
        : [{ args: ['stash', 'push', '-u', '-m', note], display: `git stash push -u -m ${quoteIfNeeded(note)}` }]
      return {
        action, ok: true, title: NL_ACTIONS.stash.label, titleGit: NL_ACTIONS.stash.gitLabel,
        steps, scripts: steps.map(s => s.display), destructive: false, message,
        paths, input: { ...input, message, stashToken: token },
      }
    }
    case 'continueMidway':
    case 'abortMidway': {
      const mode = String(input.mode || '').trim()
      const cmd = mode === 'merging' ? 'merge' : mode === 'rebasing' ? 'rebase' : mode === 'cherry-picking' ? 'cherry-pick' : ''
      if (!cmd) return need(action, 'bad-mode', ['mode'], action === 'abortMidway' ? '取消未完成的操作' : '继续未完成的操作')
      const abort = action === 'abortMidway'
      const steps = abort
        ? [{ args: [cmd, '--abort'], display: `git ${cmd} --abort` }]
        // 非交互环境里 --continue 会尝试打开编辑器，显式给个空编辑器避免卡住。
        : [{ args: ['-c', 'core.editor=true', cmd, '--continue'], display: `git ${cmd} --continue` }]
      return {
        action, ok: true,
        title: abort ? `取消未完成的${mode === 'merging' ? '合并' : mode === 'rebasing' ? '变基' : '拣选'}` : '继续未完成的操作',
        titleGit: `git ${cmd} ${abort ? '--abort' : '--continue'}`,
        steps, scripts: steps.map(s => s.display), destructive: abort, paths: [], input,
        mode,
        confirm: abort ? '取消后会回到操作开始前的状态；动手前会先自动创建一个恢复点。' : null,
      }
    }
    case 'stashPop':
    case 'stashApply':
    case 'stashDrop': {
      const { ref, oid, subject, stashId } = input
      if (!STASH_REF.test(ref) || !OID.test(oid) || !stashId) return need(action, 'stale-stash', ['ref', 'oid', 'stashId'])
      // pop 拆为按对象放回、再核对编号删除；冲突或编号漂移时保留草稿。
      const steps = []
      if (action !== 'stashDrop' && (!Array.isArray(input.parents) || !Array.isArray(input.staged))) {
        return need(action, 'stash-read', ['ref'], '请先重新预览草稿的暂存内容。')
      }
      const staged = Array.isArray(input.staged) ? input.staged : []
      if (action !== 'stashDrop') {
        const args = ['stash', 'apply', ...(staged.length ? ['--index'] : []), oid]
        steps.push({ args, display: 'git ' + args.join(' ') })
      }
      if (action !== 'stashApply') steps.push({ internal: 'stashDrop', display: 'git stash drop ' + ref })
      const label = [ref, oid.slice(0, 12), subject].filter(Boolean).join(' · ')
      return {
        action, ok: true, title: NL_ACTIONS[action].label, titleGit: NL_ACTIONS[action].gitLabel,
        steps, scripts: steps.map(s => s.display), ref, oid, subject, stashId, destructive: false, paths: [], input,
        parents: input.parents, staged, danger: isDangerous(action, input),
        confirm: NL_ACTIONS[action].label + ' · ' + label + (staged.length ? ' · 含独立暂存快照' : '') +
          (action === 'stashPop' ? '，放回并核对后删除草稿' : action === 'stashDrop' ? '，直接删除草稿' : ''),
      }
    }
    case 'resetHard': {
      const hash = (input.hash && String(input.hash).trim()) || 'HEAD'
      if (hash !== 'HEAD' && !HASH_RE.test(hash)) return need(action, 'need-hash', ['hash'], NL_ACTIONS.resetHard.label)
      const steps = [{ args: ['reset', '--hard', hash], display: `git reset --hard ${hash}` }]
      return withDanger({
        action, ok: true, title: `${NL_ACTIONS.resetHard.label}（${hash}）`, titleGit: `reset --hard ${hash}`,
        steps, scripts: steps.map(s => s.display), destructive: true, hash, paths: [], input,
        confirm: `仓库指针、暂存区、文件都会被硬生生拉回 ${hash}；未存档的修改立刻消失。`,
      }, input)
    }
    case 'clean': {
      const dirs = !!input.dirs
      const steps = [{ args: ['clean', dirs ? '-fd' : '-f'], display: `git clean ${dirs ? '-fd' : '-f'}` }]
      return withDanger({
        action, ok: true, title: NL_ACTIONS.clean.label, titleGit: `clean ${dirs ? '-fd' : '-f'}`,
        steps, scripts: steps.map(s => s.display), destructive: true, paths: [], input,
        confirm: `所有没被存档过的新文件${dirs ? '和目录' : ''}都会被删除，且无法用 git 找回。`,
      }, input)
    }
    case 'setRemote': {
      const url = (input.url && String(input.url).trim()) || ''
      if (!url || !REMOTE_URL_RE.test(url)) return need(action, 'need-remote', ['url'], NL_ACTIONS.setRemote.label)
      const name = (input.name && String(input.name).trim()) || 'origin'
      const exists = ((snap && snap.remotes) || []).some(r => r && r.name === name)
      const steps = exists
        ? [{ args: ['remote', 'set-url', name, url], display: `git remote set-url ${name} ${quoteIfNeeded(url)}` }]
        : [{ args: ['remote', 'add', name, url], display: `git remote add ${name} ${quoteIfNeeded(url)}` }]
      return {
        action, ok: true, title: NL_ACTIONS.setRemote.label, titleGit: steps[0].display,
        steps, scripts: steps.map(x => x.display), destructive: false, paths: [], input, remoteName: name, url,
      }
    }
    case 'setIdentity': {
      const name = (input.name && String(input.name).trim()) || ''
      const email = (input.email && String(input.email).trim()) || ''
      if (!name || !email || !/^[^\s@]+@[^\s@]+$/.test(email)) {
        return need(action, 'need-identity', ['name', 'email'], NL_ACTIONS.setIdentity.label)
      }
      const steps = [
        { args: ['config', 'user.name', name], display: `git config user.name ${quoteIfNeeded(name)}` },
        { args: ['config', 'user.email', email], display: `git config user.email ${quoteIfNeeded(email)}` },
      ]
      return {
        action, ok: true, title: NL_ACTIONS.setIdentity.label, titleGit: NL_ACTIONS.setIdentity.gitLabel,
        steps, scripts: steps.map(s => s.display), destructive: false, paths: [], input,
      }
    }
    default:
      return need(String(action), 'unknown-action', [])
  }
}

// ── 恢复点簿记 ────────────────────────────────────────────────────────────────
const RECOVERIES_LIMIT = 20
const { gitDirPath, metadataPath } = require('./storage-names.cjs')
const RECOVERY_PREFIX = 'refs/git-save-point/recoveries/'
const INTERNAL_IDENTITY = ['-c', 'user.name=Git Save Point', '-c', 'user.email=git-save-point@local']

/** 仓库根（executor.cwd 可能是子目录）。失败返回 null。*/
async function repoTop(ex) {
  const r = await ex.runSafe(['rev-parse', '--show-toplevel'])
  if (!r.ok) return null
  return r.stdout.trim()
}

function newRecoveryId() {
  return 'r' + randomBytes(10).toString('hex')
}

function cleanupTmp(p) {
  for (const f of [p, p + '.lock']) {
    try { fs.rmSync(f, { force: true }) } catch { /* best effort */ }
  }
}

// 真实索引只读。先把副本写成树，再以它为跟踪清单收集磁盘内容。
// 索引与 HEAD 不同时，另建一个父提交以便恢复引用同时保护两棵树。
async function makeRecovery(ex, { label, source, keepClean = false } = {}) {
  const gitDir = await gitDirPath(ex)
  if (!gitDir) return { ok: false, reason: '无法定位 Git 目录，请检查仓库后重试。' }
  const id = 'r2-' + randomBytes(10).toString('hex')
  const dir = path.join(gitDir, 'git-save-point')
  const tmp = path.join(dir, 'index-' + id)
  const opts = { env: { GIT_INDEX_FILE: tmp, GIT_NO_REPLACE_OBJECTS: '1' } }
  try {
    guard.checkOperation(gitDir)
    fs.mkdirSync(dir, { recursive: true })
    if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('恢复目录不能是符号链接。')
    const head = await guard.currentHead(ex)
    let branch
    if (source === 'agent') {
      const sym = await ex.runSafe(['symbolic-ref', '--short', '-q', 'HEAD'])
      if (!sym.ok && sym.error?.code !== 1) throw new Error('无法确认当前分支。')
      branch = sym.ok ? sym.stdout.trim() : null
    }
    const headTree = head && (await guard.git(ex, ['rev-parse', '--verify', head + '^{tree}'])).trim()
    guard.copyIndex(await guard.indexPath(ex), tmp)
    const entries = await guard.git(ex, ['ls-files', '-v', '-z'], opts)
    const indexed = entries.split('\0')
    if (indexed.pop() !== '' || indexed.some(row => !row.startsWith('H ') || !guard.validPath(row.slice(2)))) {
      throw new Error('暂存区包含冲突、特殊标志或无法确认的路径，无法安全备份。')
    }
    const indexTree = (await guard.git(ex, ['write-tree'], opts)).trim()
    const tracked = await guard.treeEntries(ex, indexTree, opts)
    if (indexed.length !== tracked.size || indexed.some(row => !tracked.has(row.slice(2)))) {
      throw new Error('无法完整记录暂存区，请先检查暂存状态。')
    }
    // 清除副本里的 stat 缓存，避免时间戳和长度相同的不同内容被当作未修改。
    fs.rmSync(tmp, { force: true })
    await guard.git(ex, ['read-tree', indexTree], opts)
    await guard.git(ex, ['add', '-A'], opts)
    const tree = (await guard.git(ex, ['write-tree'], opts)).trim()
    const rawTree = await bytes.capture(ex, tree, opts)
    // AI 的干净起点也要有独立 ID。仍使用同一套父提交和索引校验来还原。
    if (!keepClean && rawTree === headTree && tree === headTree && indexTree === headTree &&
        (source !== 'auto' || !await bytes.mayConvert(ex, tracked))) {
      return { ok: true, recovery: null, reason: 'nothing-to-save' }
    }

    const parents = head ? ['-p', head] : []
    const commitTree = async (oid, message) => (await guard.git(ex,
      [...INTERNAL_IDENTITY, 'commit-tree', oid, ...parents, '-m', message])).trim()
    if (indexTree !== headTree) {
      const indexCommit = await commitTree(indexTree, 'Git Save Point 暂存区')
      parents.push('-p', indexCommit)
    }
    if (rawTree !== tree) {
      const rawCommit = await commitTree(rawTree, 'Git Save Point 工作区原始字节')
      parents.push('-p', rawCommit)
    }
    const commit = await commitTree(tree, `Git Save Point 安全回退点${label ? '：' + label : ''}（${new Date().toISOString()}）`)
    const ref = RECOVERY_PREFIX + id
    const recovery = {
      id, kind: 'tree', format: 2, ref, commit, tree, rawTree, indexTree, head,
      ...(source === 'agent' ? { branch } : {}),
      label: label || '',
      source: source === 'agent' ? 'agent' : source === 'auto' ? 'auto' : 'manual',
      createdAt: Date.now(),
    }
    await guard.git(ex, ['update-ref', ref, commit, ''])
    try {
      const raw = await bytes.evidence(ex, recovery)
      // 同一对象只回读一次，包括只在索引中存在的内容。
      const blobs = new Map()
      for (const entries of [raw, tracked]) {
        for (const entry of entries.values()) blobs.set(entry.oid, entry)
      }
      await bytes.readBlobs(ex, blobs)
      appendRecoveries(gitDir, [recovery])
    } catch (err) {
      await ex.runSafe(['update-ref', '-d', ref, commit])
      throw err
    }
    return { ok: true, recovery }
  } catch (err) {
    return { ok: false, reason: err.message + ' 请检查文件、Git 对象和恢复目录是否可用，等其他操作结束后重试。' }
  } finally {
    cleanupTmp(tmp)
  }
}

/** 列出某个快照包含的文件变更（相对它的父提交 / 根提交）。
 *  返回 { ok:true, files:[{path,adds,dels,state}], summary:{files,adds,dels} }。*/
async function recoveryDetail(ex, recovery) {
  if (!recovery || !recovery.ref) return { ok: false, reason: 'bad-recovery' }
  const target = recovery.rawTree || recovery.commit || recovery.ref
  const base = recovery.head ? [recovery.head] : []
  if (!base.length && recovery.rawTree) {
    base.push(createHash(target.length === 64 ? 'sha256' : 'sha1').update('tree 0\0').digest('hex'))
  }
  const range = [...base, target]
  const diff = ['diff-tree', '--root', '--no-commit-id', '-r', '-z', '-M']
  const ns = await ex.runSafe([...diff, '--numstat', ...range])
  if (!ns.ok) return { ok: false, reason: (ns.error && ns.error.plain) || 'detail-failed', hint: ns.error && ns.error.hint }
  const st = await ex.runSafe([...diff, '--name-status', ...range])
  const adds = new Map(parseNumstatZ(ns.stdout).map(row => [row.path, row]))
  const status = st.ok ? parseNameStatusZ(st.stdout) : new Map()

  if (recovery.indexTree && base.length) {
    const staged = await ex.runSafe([...diff, '--numstat', ...base, recovery.indexTree])
    if (!staged.ok) return { ok: false, reason: 'detail-failed' }
    for (const row of parseNumstatZ(staged.stdout)) {
      if (!adds.has(row.path)) adds.set(row.path, row)
    }
  }
  const files = []
  for (const [p, v] of adds) {
    files.push({
      path: p,
      adds: Number.isFinite(v.adds) ? v.adds : 0,
      dels: Number.isFinite(v.dels) ? v.dels : 0,
      state: stateFromCode(status.get(p)?.code || (v.renameFrom ? 'R' : 'M')),
      ...(v.renameFrom ? { renameFrom: v.renameFrom } : {}),
    })
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  const total = files.reduce((acc, f) => ({ adds: acc.adds + f.adds, dels: acc.dels + f.dels }), { adds: 0, dels: 0 })
  return { ok: true, id: recovery.id, label: recovery.label || '', source: recovery.source || 'manual', createdAt: recovery.createdAt, files, summary: { files: files.length, adds: total.adds, dels: total.dels } }
}

function stateFromCode(code) {
  switch (code) {
    case 'A': return 'added'
    case 'D': return 'deleted'
    case 'R': return 'renamed'
    case 'M': return 'modified'
    case 'C': return 'added'
    default: return 'modified'
  }
}

/** 目标和清理范围必须在修改任何文件前确定。旧恢复点只有工作树。 */
async function applyRecovery(ex, recovery, options) {
  if (!recovery?.ref) return { ok: false, reason: 'bad-recovery' }
  try {
    return await guard.withLockedIndex(ex, env => restoreTrees(ex, recovery, env, options))
  } catch (err) {
    return { ok: false, reason: err.message }
  }
}

async function restoreTrees(ex, recovery, env, options) {
  let protectedId = null
  let staging, writeback
  try {
    const plan = await guard.planTree(ex, recovery.commit || recovery.ref)
    const legacy = recovery.kind === 'stash'
    // 新点缺失原始树或版本字段时禁止退回到有损的旧检出流程。
    const raw = recovery.format !== undefined || recovery.rawTree !== undefined || recovery.ref.startsWith(RECOVERY_PREFIX + 'r2-')
      ? await bytes.evidence(ex, recovery) : null
    if (raw) {
      if (raw.size !== plan.keep.size || [...raw.keys()].some(p => !plan.keep.has(p))) {
        throw new Error('原始文件清单与目标树不符，已取消还原。')
      }
      staging = fs.mkdtempSync(env.GIT_INDEX_FILE + '-raw-')
      await bytes.readBlobs(ex, raw, staging)
    }
    let extra
    if (legacy) {
      // 旧 stash 的第三父提交包含未跟踪文件。查询出错时不能只恢复一半。
      const parents = await guard.git(ex, ['rev-list', '--parents', '-1', plan.target])
      const third = parents.trim().split(/\s+/)[3]
      if (third) extra = await guard.planTree(ex, third)
    }
    if (recovery.indexTree !== undefined) {
      // 索引树必须仍是该恢复点父提交所保护的对象，在写文件前验证并完成索引准备。
      const tree = recovery.indexTree
      if (!raw) {
        const parents = await guard.git(ex, ['rev-list', '--parents', '-1', plan.target])
        const last = parents.trim().split(/\s+/).at(-1)
        if (last === plan.target || tree !== (await guard.git(ex, ['rev-parse', '--verify', last + '^{tree}'])).trim()) {
          throw new Error('恢复点的暂存版本不完整，已取消还原。')
        }
      }
      const opts = { env: raw ? { ...env, GIT_NO_REPLACE_OBJECTS: '1' } : env }
      const staged = await guard.treeEntries(ex, tree, opts)
      if (raw) {
        const checked = new Set([...raw.values()].map(e => e.oid))
        await bytes.readBlobs(ex, [...staged.values()].filter(e => !checked.has(e.oid)))
      }
      await guard.git(ex, ['read-tree', tree], opts)
    }
    const protect = await makeRecovery(ex, {
      label: '恢复前自动保护当前进度', source: 'auto', keepClean: true,
    })
    if (!protect.ok) return { ok: false, reason: '恢复前保护失败：' + protect.reason, stage: 'protect' }
    protectedId = protect.recovery?.id || null
    writeback = raw
      ? await restoreWrite.install(ex, plan, bytes.prepared(raw, staging), protect.recovery, readRecoveries)
      : await checkoutTree(ex, plan, protect.recovery, env, { extra })
    const cleanup = legacy ? null : await pruneFiles(ex, plan, protect.recovery, options)
    cleanup?.verify()
    writeback.verify()
    return { ok: true, forced: true, protectedId, writeback: writeback.receipt(), pruned: cleanup ? plan.remove.length : 0,
      ...(cleanup && { cleanup: cleanup.receipt() }),
      ...(!raw ? { warning: '旧恢复点未保存原始字节，正文和换行只能按 Git 保存的版本还原。' } : {}) }
  } catch (err) {
    return { ok: false, reason: err.message, protectedId,
      ...(err.writeback ? { stage: 'writeback', writeback: err.writeback } : writeback && { writeback: writeback.receipt() }),
      ...(err.cleanup && { stage: 'prune', cleanup: err.cleanup }) }
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true })
  }
}

// 历史版本仍由 Git 做检出转换。只向空的私有目录检出，不让 Git 覆写用户路径。
// 单文件由调用方先准备临时索引。旧 stash 第三父与主树一起检查、写回。
async function checkoutTree(ex, plan, point, env, { extra, single } = {}) {
  const dir = fs.mkdtempSync(env.GIT_INDEX_FILE + '-checkout-')
  const opts = { env: { ...env, GIT_INDEX_FILE: path.join(dir, 'index') } }
  const prepared = new Map()
  const present = new Set()
  try {
    for (const tree of extra ? [plan, extra] : [plan]) {
      const dest = fs.mkdtempSync(path.join(dir, 'target-'))
      if (!single) await guard.git(ex, ['read-tree', tree.target], opts)
      if (tree.keep.size) {
        const prefix = '--prefix=' + dest.split(path.sep).join('/') + '/'
        await guard.git(ex, ['checkout-index', prefix, ...(single ? ['--', single] : ['-a'])], single ? { env } : opts)
      }
      for (const p of single ? [single] : tree.keep) {
        if (prepared.has(p)) throw new Error('旧恢复点包含重复路径：' + p)
        prepared.set(p, tree.keep.has(p) ? path.join(dest, p) : null)
        if (tree.present.has(p)) present.add(p)
      }
    }
    return await restoreWrite.install(ex, { root: plan.root, present }, prepared, point, readRecoveries)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function progress(options, phase, counts) {
  try { options?.onProgress?.({ phase, ...counts }) } catch { /* 进度反馈不影响写入 */ }
}

// 严格沿用读档前冻结的文件清单。逐个复核并立即记录成功项，
// 大批量清理时分段让出事件循环，供面板查询进度。
async function pruneFiles(ex, plan, point, options) {
  const total = plan.remove.length
  progress(options, 'prune', { done: 0, total })
  if (!total) return null
  const cleanup = await createCleanup(ex, plan, point, readRecoveries)
  for (const [i, p] of plan.remove.entries()) {
    cleanup.move(p, i)
    emit(options, { cmd: '移入清理保留目录 ' + quoteIfNeeded(p), code: 0, stdout: '', stderr: '' })
    const done = i + 1
    if (done % 50 === 0 || done === total) {
      progress(options, 'prune', { done, total })
      if (done < total) {
        await new Promise(resolve => setImmediate(resolve))
        cleanup.verify(done - 50)
      }
    }
  }
  return cleanup
}

function readRecoveries(dir) {
  const p = metadataPath(dir, 'recoveries', true)
  try {
    const stat = fs.lstatSync(p, { throwIfNoEntry: false })
    if (!stat) return []
    if (!stat.isFile()) throw new Error('清单不是普通文件。')
    const list = JSON.parse(fs.readFileSync(p, 'utf8'))
    if (!Array.isArray(list)) throw new Error('清单格式无效。')
    return list
  } catch (err) {
    throw new Error('无法读取恢复点清单。' + err.message)
  }
}

async function loadRecoveries(ex) {
  const dir = await gitDirPath(ex)
  return dir ? uniqueRecoveries(readRecoveries(dir)) : []
}

// 旧版可能重复追加同一个 ID。最后一条为准，去重后再计算容量。
function uniqueRecoveries(list) {
  const byId = new Map()
  for (const item of list) {
    if (!item?.id) throw new Error('恢复点清单缺少 ID。')
    byId.delete(item.id)
    byId.set(item.id, item)
  }
  return [...byId.values()].slice(-RECOVERIES_LIMIT)
}

// 读取、合并和原子替换在同一个仓库锁内同步完成。锁或清单异常时保留现场。
function appendRecoveries(dir, additions) {
  const file = metadataPath(dir, 'recoveries')
  const lock = file + '.lock'
  const fd = fs.openSync(lock, 'wx')
  try {
    const kept = writeRecoveries(file, uniqueRecoveries(readRecoveries(dir).concat(additions)))
    if (JSON.stringify(readRecoveries(dir)) !== JSON.stringify(kept)) throw new Error('恢复点清单回读不一致。')
    return kept
  } finally {
    fs.closeSync(fd)
    fs.unlinkSync(lock)
  }
}

function writeRecoveries(file, kept) {
  const tmp = file + '.' + newRecoveryId()
  try {
    fs.writeFileSync(tmp, JSON.stringify(kept, null, 2), { flag: 'wx' })
    fs.renameSync(tmp, file)
    return kept
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

async function saveRecoveries(ex, list) {
  return appendRecoveries(await gitDirPath(ex), list)
}

// ── executePlan：拦截 → 保护 → 执行 ──────────────────────────────────────────
/** options: { confirmed?:boolean, onStep?:fn, onProgress?:fn }
 *  返回: {ok, needConfirm?, danger?, executed, recoveryId?, recoveryFailed?,
 *         failedStep?, error?, hint?, missing?} —— 绝不抛出。*/
async function executePlan(ex, plan, options = {}) {
  if (!plan || !plan.ok) {
    return { ok: false, error: plan?.message || plan?.error || 'bad-plan', missing: plan?.missing || [] }
  }
  const danger = plan.danger || isDangerous(plan.action, plan.input || {})
  if ((danger || STASH_ACTIONS.includes(plan.action)) && options.confirmed !== true) {
    return { ok: false, needConfirm: true, danger }
  }

  try {
    // 同步 buildPlan 的调用方也要先验证，尤其要早于切换前的存档或草稿。
    if (BRANCH_ACTIONS.includes(plan.action)) {
      const error = await branchError(ex, plan.branchName)
      if (error) return { ok: false, error }
      if (plan.action === 'switchBranch') {
        // checkout 在分支不存在时会退化为检出同名文件。
        await guard.git(ex, ['show-ref', '--verify', 'refs/heads/' + plan.branchName])
      }
    }
    if (isSave(plan)) return await executeSave(ex, plan, options)
    // 同一宿主的会话和关联工作树共享 refs/stash，不能并发通过同一次编号核对。
    if (STASH_ACTIONS.includes(plan.action) || plan.steps.some(step => step.args?.[0] === 'stash')) {
      const dir = (await guard.git(ex, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trimEnd()
      const key = fs.realpathSync.native(dir)
      if (activeStashes.has(key)) return { ok: false, code: 'stash-busy', error: '草稿箱正在操作，请刷新后重试。' }
      activeStashes.add(key)
      try { return await runPlan(ex, plan, options) }
      finally { activeStashes.delete(key) }
    }
    if (plan.action === 'rollbackSave') {
      const reviewed = plan.commitTarget ? plan : await reviewRollback(ex, plan)
      if (options.token !== undefined && options.token !== reviewed.token) throw savePlan.stale()
      return await refs.withCommitIndex(ex, reviewed.commitTarget, env => runPlan(ex, reviewed, options, env))
    }
    if (['restore', 'revert', 'discard', 'rollback', 'resetHard', 'clean'].includes(plan.action)) {
      return await guard.withLockedIndex(ex, env => runPlan(ex, plan, options, env))
    }
    return await runPlan(ex, plan, options, plan.action === 'stage' ? guard.literal : undefined)
  } catch (err) {
    return {
      ok: false, error: err.message, code: err.code,
      ...(err.committed && { committed: true, hash: err.hash, branch: err.branch, executed: err.executed,
        recoveryId: err.recoveryId, writeback: err.writeback, cleanup: err.cleanup }),
    }
  }
}

async function executeSave(ex, plan, options) {
  const step = plan.steps.find(s => s.args[0] === 'commit')
  try {
    const save = plan.save || await savePlan.previewSave(ex, saveOptions(plan))
    savePlan.authorize(save, options.token, options.riskConfirmed)
    if (save.scope === 'nothing') {
      const raw = await guard.git(ex, ['status'])
      return { ok: false, error: '没有可存档的改动。', raw }
    }
    const done = await savePlan.commitSave(ex, save, step.args)
    for (const s of plan.steps) {
      if (s === step) break
      emit(options, { cmd: s.display, code: 0, stdout: '', stderr: '' })
    }
    emit(options, { cmd: step.display, code: 0, stdout: done.stdout, stderr: done.stderr })
    const receipt = { hash: done.hash, branch: done.branch, paths: done.paths, scope: save.scope }
    if (plan.action === 'switchBranch') {
      const next = await runPlan(ex, { ...plan, steps: plan.steps.slice(-1) }, options)
      return { ...next, ...receipt, executed: (next.executed || 0) + 2 }
    }
    return { ...receipt, ok: true, executed: plan.steps.length }
  } catch (err) {
    if (err.args) emit(options, { cmd: step.display, code: err.code, stderr: err.raw, plain: err.plain })
    return {
      ok: false, executed: err.committed ? plan.steps.indexOf(step) + 1 : 0,
      committed: err.committed, branch: err.branch, hash: err.hash, paths: err.paths,
      error: err.plain || err.message, hint: err.hint, raw: err.raw,
      needsConfig: err.needsConfig, code: err.code, token: err.token, warnings: err.warnings,
    }
  }
}

// Git 的按路径 stash 仍会把整个暂存区写进草稿，且遇到已暂存的删除会先
// 建草稿再报 pathspec 错误。单独从 HEAD 构造只含所选暂存版的索引，
// 让 Git 从磁盘读到删除。真实索引仅在收起成功后同步所选路径。
async function stashPaths(ex, paths, push) {
  return guard.withLockedIndex(ex, async env => {
    const tmp = env.GIT_INDEX_FILE + '-stash'
    const opts = { env: { ...guard.literal, GIT_INDEX_FILE: tmp } }
    try {
      const head = await guard.resolveCommit(ex, 'HEAD')
      const tree = (await guard.git(ex, ['write-tree'], { env })).trim()
      const removed = guard.pathsZ(await guard.git(ex,
        ['diff', '--cached', '--no-renames', '--diff-filter=D', '--name-only', '-z', head, '--', ...paths], { env }))
      for (const p of removed) {
        if (guard.checkFile(ex.cwd, p)) throw new Error('暂存删除的路径已被同名文件占用，已停止收草稿：' + p)
      }
      await guard.git(ex, ['read-tree', head], opts)
      await guard.git(ex, ['reset', '-q', tree, '--', ...paths], opts)
      if (removed.size) await guard.git(ex, ['reset', '-q', head, '--', ...removed], opts)
      await guard.git(ex, ['reset', '-q', head, '--', ...paths], { env })
      return await push(opts)
    } finally {
      cleanupTmp(tmp)
    }
  })
}

// stash push 先写日志，再清理工作树，退出码不能单独证明是否已创建。
// 仅认领同时出现在提交正文和 reflog 中的本次随机编号，不依赖栈顶位置。
async function pushDraft(ex, plan, step) {
  const marker = '[gsp-' + plan.input.stashToken + ']'
  const args = [...step.args]
  if (!args[4].endsWith(marker)) args[4] += ' ' + marker
  const key = JSON.stringify([...plan.paths].sort())
  const find = async list => {
    const items = list.filter(it => it.subject.endsWith(marker))
    if (!items.length) return null
    const item = items[0]
    const message = await guard.git(ex, ['show', '-s', '--format=%B', item.oid])
    if (items.length !== 1 || !message.trimEnd().endsWith(marker)) throw new Error('草稿标识不唯一或说明已变化。')
    return item.oid
  }
  const fail = (code, plain, cause, oid) => ({ ok: false, code, oid,
    error: { plain, raw: cause?.raw || cause?.message, hint: oid ? null : cause?.hint,
      needsConfig: oid ? null : cause?.needsConfig, code: cause?.code || 1 } })
  let prior
  try {
    const list = await listStashes(ex)
    prior = await find(list)
    // 用户也可能从文件选择器重新预览。只有选区、工作版、暂存版均与上次
    // 部分成功的草稿一致且没有新增未跟踪项时，才按重复请求处理。
    const previous = incompleteStashes.get(ex)?.get(key)
    if (!prior && previous && list.some(it => it.oid === previous)) {
      const changed = args => guard.git(ex, [...args, '-z', '--', ...plan.paths], { env: guard.literal })
      const fresh = await Promise.all([
        changed(['diff', '--name-only', previous]),
        changed(['diff', '--cached', '--name-only', previous + '^2']),
        changed(['ls-files', '--others', '--exclude-standard']),
      ])
      if (fresh.every(text => !text)) prior = previous
    }
  } catch (err) { return fail('stash-unknown', '无法核对已有草稿，请先刷新清单。未再次执行收起。', err) }
  if (prior) return fail('stash-replayed', '这次操作已创建草稿，未重复收起。请核对草稿和当前文件。', null, prior)
  let result, error
  try {
    const push = async opts => (result = await ex.runSafe(args, opts))
    if (plan.paths.length) await stashPaths(ex, plan.paths, push)
    else await push()
  } catch (err) { error = err }
  if (!result) return fail('stash-not-created', '未创建草稿。' + error.message, error)
  let oid
  try {
    oid = await find(await listStashes(ex))
    if (!oid) {
      if (result.ok && /No local changes to save/.test(result.stdout)) {
        return fail('stash-not-created', '选区没有可收起的改动，未创建草稿。')
      }
      if (!result.ok && !/Saved working directory/.test(result.error.raw)) {
        return fail('stash-not-created', '未创建草稿。' + result.error.plain, result.error)
      }
      throw new Error('未找到与本次操作对应的草稿。')
    }
    if (result.ok && !error) {
      const rest = await guard.git(ex, ['status', '--porcelain', '-z', '-uall', '--', ...plan.paths], { env: guard.literal })
      if (!rest) {
        incompleteStashes.get(ex)?.delete(key)
        return { ...result, oid }
      }
    }
  } catch (err) {
    if (!oid) return fail('stash-unknown', '无法核实本次草稿是否已创建。请先核对清单和文件，勿重复收起。', err)
    error = err
  }
  if (!incompleteStashes.has(ex)) incompleteStashes.set(ex, new Map())
  incompleteStashes.get(ex).set(key, oid)
  return fail('stash-incomplete', '草稿已创建，但工作区或暂存区未清理完毕或无法核实。请核对草稿和当前文件，勿重复收起。',
    error || result.error, oid)
}

function draftFailure(code, executed, error) {
  return { ok: false, executed, code,
    ...(executed ? { applied: true, error: '改动已放回，未能删除草稿。请核对刷新后的列表，仅重新确认删除，勿重复放回。', hint: error }
      : { error }) }
}

async function runPlan(ex, plan, options, env) {
  let steps, tree, point, cleanup, writeback, commit
  const rollback = plan.action === 'rollback' || plan.action === 'rollbackSave'
  if (rollback) progress(options, 'check')
  try {
    if (['rollback', 'rollbackSave', 'resetHard'].includes(plan.action)) tree = await guard.planTree(ex, plan.hash)
    if (plan.commitTarget && tree.target !== plan.commitTarget.revision) throw savePlan.stale()
    steps = await materializeSteps(ex, plan)
  } catch (err) {
    return { ok: false, error: err.message }
  }
  let recoveryId = null
  if (plan.destructive) {
    if (rollback) progress(options, 'backup')
    const rec = await makeRecovery(ex, {
      label: plan.title, source: 'auto', keepClean: rollback,
    })
    if (!rec.ok) {
      return {
        ok: false, error: 'recovery-failed', recoveryFailed: true,
        hint: '没能创建安全回退点（' + (rec.reason || '未知原因') + '）。为避免丢代码，本次操作已取消。',
      }
    }
    point = rec.recovery
    recoveryId = point?.id || null
  }

  let executed = 0, verifyStash, draftOid
  for (const step of steps) {
    let r
    let display = step.display
    try {
      if (STASH_ACTIONS.includes(plan.action)) {
        const current = await stashTarget(ex, plan)
        if (step.args?.[1] === 'apply' && current.dropOnly) {
          return draftFailure('stash-applied', 0, '改动已放回。请核对草稿，仅重新确认删除。')
        }
        if (current.error || current.stashId !== plan.stashId || current.oid !== plan.oid) {
          return draftFailure(current.error || 'stale-stash', executed, current.plain || STALE_STASH)
        }
      }
      if (step.internal === 'stashDrop' || (step.args?.[0] === 'stash' && step.args[1] === 'drop')) {
        r = await dropStash(ex, plan, verifyStash)
      } else if (step.args?.[1] === 'apply' && STASH_ACTIONS.includes(plan.action) && plan.staged.length) {
        r = await applyStaged(ex, plan, step.args)
        verifyStash = r.verify
      } else if (step.internal === 'rm') {
        if (guard.checkFile(ex.cwd, step.path)) fs.unlinkSync(path.join(ex.cwd, step.path))
        r = { ok: true }
      } else if (plan.action === 'stash') {
        r = await pushDraft(ex, plan, step)
        draftOid = r.oid
      } else if (step.internal === 'checkoutTree') {
        progress(options, 'checkout')
        if (plan.commitTarget) {
          if (point.head !== plan.commitTarget.head) throw savePlan.stale()
          await refs.checkTarget(ex, plan.commitTarget)
        }
        writeback = await checkoutTree(ex, tree, point, env)
        r = { ok: true }
      } else if (step.internal === 'prune') {
        writeback.verify()
        cleanup = await pruneFiles(ex, tree, point, options)
        cleanup?.verify()
        r = { ok: true }
      } else if (plan.action === 'rollbackSave') {
        progress(options, 'commit')
        display = '提交前复核读档写回和清理结果'
        const target = plan.commitTarget
        await guard.git(ex, ['read-tree', tree.target], { env })
        // 保留原复核，钩子运行后及引用事务锁内再次核对写回槽、清理槽和实际目标。
        const verify = () => {
          cleanup?.verify()
          writeback.verify()
        }
        verify()
        await refs.checkTarget(ex, target)
        if ((await guard.git(ex, ['write-tree'], { env })).trim() !== target.tree) throw savePlan.stale()
        if (target.head && (await guard.git(ex, ['rev-parse', target.head + '^{tree}'])).trim() === target.tree) {
          throw new Error('读档结果与当前存档相同，没有可提交的改动。')
        }
        display = step.display
        const hash = await refs.publish(ex, target, step.args.at(-1), { env, verify })
        commit = { hash, branch: target.branch }
        r = { ok: true, stdout: hash }
      } else {
        const args = plan.action === 'resetHard' ? ['reset', '--hard', tree.target] : step.args
        r = await ex.runSafe(args, { env })
      }
    } catch (err) {
      r = { ok: false, error: { plain: err.plain || err.message, raw: err.raw, needsConfig: err.needsConfig,
        code: err.code || 1, cleanup: err.cleanup, writeback: err.writeback } }
    }
    if (r.ok && plan.action === 'stashPop' && step.args?.[1] === 'apply') markApplied(ex, plan)
    if (options.onStep) {
      try {
        options.onStep({
          cmd: display,
          code: r.ok ? 0 : (r.error && r.error.code),
          stdout: r.ok ? r.stdout : '',
          stderr: r.ok ? r.stderr : (r.error && r.error.raw) || '',
          plain: r.ok ? '' : (r.error && r.error.plain) || '',
        })
      } catch { /* 回调不得影响主流程 */ }
    }
    if (r.ok && step.internal === 'prune') {
      // 进度和步骤回调也可能伴随外部写入。在返回成功前核对实际结果。
      try { writeback.verify() } catch (err) {
        display = '复核读档写回结果'
        r = { ok: false, error: { plain: err.message, writeback: err.writeback } }
      }
    }
    if (!r.ok) {
      if (STASH_ACTIONS.includes(plan.action)) {
        const failure = draftFailure(r.code || 'stash-apply', executed, r.error?.plain)
        if (failure.code === 'stash-changed') {
          failure.error = '放回后文件或暂存版本已变化，已保留草稿。请核对两版，勿重复放回。'
        }
        if (failure.code === 'stash-apply') failure.hint = '已保留草稿，请检查工作区和冲突，核对后再操作。'
        return { ...failure, failedStep: display, raw: r.error?.raw }
      }
      return {
        ok: false, executed: r.code === 'stash-incomplete' ? 1 : executed, failedStep: display, recoveryId,
        ...(plan.action === 'stash' && { code: r.code, oid: draftOid }),
        ...(r.error?.writeback ? { code: 'writeback-incomplete', writeback: r.error.writeback }
          : writeback && { writeback: writeback.receipt() }),
        ...(r.error?.cleanup ? { code: 'prune-incomplete', cleanup: r.error.cleanup }
          : cleanup && { cleanup: cleanup.receipt() }),
        error: (plan.branchName && r.error?.raw) || r.error?.plain || 'git 执行失败',
        hint: r.error && r.error.hint,
        raw: (r.error && r.error.raw) || '',
        needsConfig: (r.error && r.error.needsConfig) || null,
      }
    }
    executed += 1
  }
  return { ok: true, executed, recoveryId, ...commit, ...(draftOid && { oid: draftOid }),
    ...(writeback && { writeback: writeback.receipt() }),
    ...(cleanup && { cleanup: cleanup.receipt() }) }
}

function emit(options, payload) {
  if (!options || !options.onStep) return
  try { options.onStep(payload) } catch { /* ignore */ }
}

// 预览判定为恢复的文件，不得因索引变化或查询失败而切换为删除。
async function materializeSteps(ex, plan) {
  if (!['revert', 'restore', 'discard'].includes(plan.action)) return plan.steps
  const files = await guard.inventory(ex)
  const discard = plan.action === 'discard'
  const head = discard ? null : await guard.resolveCommit(ex, 'HEAD')
  const atHead = head && await guard.treePaths(ex, head)
  const all = plan.paths.length === 1 && plan.paths[0] === '.'
  const selected = all ? new Set([...atHead, ...files.tracked]) : plan.paths
  const deletes = new Set(plan.steps.filter(s => s.internal === 'rm').map(s => s.path))
  const recreated = new Set(plan.steps.map(s => s.recreated).filter(Boolean))
  const steps = []
  for (const p of selected) {
    const exists = files.inspect(p)
    if (recreated.has(p)) {
      if (!exists || !files.untracked.has(p) || files.tracked.has(p) || !atHead?.has(p)) {
        throw new Error('同名文件状态已变化，请重新确认：' + p)
      }
      steps.push(restoreStep(p, false, head, true))
      continue
    }
    if (files.untracked.has(p) !== deletes.has(p)) throw new Error('文件跟踪状态已变化，请重新确认：' + p)
    if (deletes.has(p)) {
      if (!exists || files.tracked.has(p) || atHead?.has(p)) throw new Error('无法确认新增文件：' + p)
      steps.push(removeStep(p))
    } else {
      if (!files.tracked.has(p) && !atHead?.has(p)) throw new Error('无法确认文件的跟踪状态：' + p)
      if (!all) steps.push(restoreStep(p, discard, head))
    }
  }
  return all ? [restoreStep('.', false, head)] : steps
}

// ── initRepo：一键开启版本保护 ────────────────────────────────────────────────
const GITIGNORE_TEMPLATE = [
  '# Git Save Point 自动生成的忽略清单（可自由修改）',
  'node_modules/',
  'dist/',
  'build/',
  'out/',
  '.venv/',
  'venv/',
  '__pycache__/',
  '.DS_Store',
  'Thumbs.db',
  '*.log',
  '.tmp/',
  '',
].join('\n')

/** 未初始化目录 → git init + .gitignore（已存在则不覆盖/不重复追加）。
 *  注意：当父目录本身是 Git 仓库时，绝不能被 `rev-parse --git-dir` 向上爬到的
 *  父级 .git 骗过 —— 必须检查目标目录自己是否已有 .git。*/
async function initRepo(ex) {
  const targetDir = ex && typeof ex.cwd === 'string' && ex.cwd ? path.resolve(ex.cwd) : ''
  if (targetDir) {
    if (fs.existsSync(path.join(targetDir, '.git'))) return { ok: true, already: true }
  } else {
    const probe = await ex.runSafe(['rev-parse', '--git-dir'])
    if (probe.ok) return { ok: true, already: true }
  }

  const init = await ex.runSafe(['init'])
  if (!init.ok) return { ok: false, error: init.error && init.error.plain }

  const giRoot = targetDir || (await repoTop(ex)) || '.'
  const giPath = path.join(giRoot, '.gitignore')
  let wrote = false
  try {
    if (!fs.existsSync(giPath)) {
      fs.writeFileSync(giPath, GITIGNORE_TEMPLATE, 'utf8')
      wrote = true
    }
  } catch { /* best effort */ }
  return { ok: true, already: false, gitignore: wrote ? 'created' : 'exists' }
}

module.exports = {
  NL_ACTIONS, GIT_TUTOR, DANGER_RULES,
  classifyIntent, buildPlan, isDangerous, displayOf, splitPaths,
  probeUpstream, buildActionPlan, stashTarget, STASH_ACTIONS,
  makeRecovery, applyRecovery, recoveryDetail, loadRecoveries, saveRecoveries, checkoutTree,
  RECOVERIES_LIMIT, RECOVERY_PREFIX,
  executePlan, initRepo, GITIGNORE_TEMPLATE,
}
