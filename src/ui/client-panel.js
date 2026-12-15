'use strict'
// dsh-git-save-point · web client (DeepSeek Harness).
// Registers a right-sidebar page (kind "git-save-point"), its title, and a
// composer dock strip that surfaces pending changes. All data comes from
// the host plugin's /api/git-save-point JSON API.
//
// Conventions (per DSH plugin practices):
// - No external deps: React comes from the module table, styles are inline
//   <style> elements scoped with .gsp-* classes, all visible strings go
//   through the locale service.
// - Colours come from the DSH theme tokens (--dsw-alias-*), so the panel is
//   readable in both light and dark themes.

export function createGitSavePointClient({ React, callApi, getSession, onModeChange } = {}) {
    const { createElement: h, useState, useEffect, useMemo, useCallback, useRef } = React

    const NS = 'dsh-git-save-point'
    const TAB_KIND = 'git-save-point'
    const TAB_ID = 'dsh-git-save-point'
    const API_PATH = '/api/git-save-point'

    // ── locale dictionaries (mirrors locale/*.json panel keys) ────────────────
    // Keys ending in ".git" hold the command-mode wording of the same term;
    // helper tl() falls back to the plain wording when a twin is missing.
    const DICTS = {
      zh: {
        'tab.title': 'Git Save Point',
        'guide.title': 'Git Save Point',
        'guide.description': '可视化查看工作区变更：完整文件树、Diff、提交历史。新手模式用"存档/回档"的说法操作 Git；命令模式直接看真实 Git 命令与术语。',
        'banner.pending': '{n} 处改动',
        'banner.pendingOne': '1 处改动',
        'banner.pendingShort': '待存 {n} 项',
        'banner.view': '展开',
        'banner.undo': '退回改码前',
        'common.loading': '加载中…',
        'common.refresh': '刷新',
        'common.error': '出错了',
        'common.retry': '重试',
        'common.close': '关闭',
        'common.cancel': '取消',
        'common.notRepoTitle': '当前目录还不是 Git 仓库',
        'common.notRepoBody': '开启版本保护后，Agent 的每次改动都可以存档、对比和撤销。',
        'common.initRepo': '开启版本保护',
        'common.noChanges': '工作区很干净，没有待处理的变更',
        'common.files': '共 {n} 个文件',
        'common.changedFiles': '待处理变更',
        'mode.plain': '自然语言',
        'mode.git': 'Git 命令',
        'mode.plainHint': '用存档/回档的语言操作，隐藏 Git 术语',
        'mode.gitHint': '显示真实 Git 命令与术语',
        'mode.globalHint': '全局默认模式（对所有页面生效）',
        'mode.pageHint': '仅在当前页面生效，切换页面后恢复全局设置',
        'tree.viewAll': '全部文件',
        'tree.viewAll.git': '工作树 · 全部文件',
        'tree.viewChanged': '只看变更',
        'tree.viewChanged.git': '仅变更文件',
        'tree.more': '点击加载目录内容…',
        'tree.empty': '没有可显示的文件',
        'tree.loading': '加载中…',
        'tree.dirStats': '',
        'status.modified': '已修改', 'status.added': '新增', 'status.deleted': '已删除',
        'status.untracked': '未跟踪', 'status.renamed': '重命名', 'status.conflict': '冲突',
        'status.ignored': '已忽略', 'status.changed': '有变更', 'status.clean': '无变更',
        'status.stagedTag': '已暂存', 'status.untrackedTag': '新文件',
        'status.unstagedTag': '未暂存', 'status.partialTag': '部分暂存',
        'branch.invalidName': '分支名无效，请修改后重试。',
        'status.branch': '分支', 'status.ahead': '领先远程 {n} 个提交', 'status.behind': '落后远程 {n} 个提交',
        'conflict.title': '检测到 {n} 个文件的内容冲突',
        'conflict.body': '冲突的意思：两个人（或两次操作）改了同一个文件的同一个位置，Git 不知道听谁的，把两份都保留了下来，等你拍板。这不是出错，文件都还在。',
        'conflict.steps': '怎么处理：① 点开带「冲突」标记的文件，找到黄色高亮的 <<<<<<< 到 >>>>>>> 区块；② 两份内容都看一眼，留下想要的（可以都留或改写），删掉标记行；③ 回来点「保存当前进度」，这次冲突就解决了。',
        'nav.files': '文件',
        'nav.files.git': '工作树 Worktree',
        'nav.history': '历史',
        'nav.history.git': '提交日志 Log',
        'nav.recovery': '恢复点',
        'nav.recovery.git': '恢复点 Recovery',
        'nav.stash': '草稿箱',
        'nav.stash.git': '草稿 Stash',
        'diff.back': '返回工作区',
        'diff.stagedMode': '暂存区对比',
        'diff.worktreeMode': '工作区对比',
        'diff.binary': '二进制文件，无法显示文本对比',
        'diff.truncated': '文件过大，仅显示前 64KB',
        'diff.newFile': '全新文件，将整体加入存档',
        'diff.newFileTitle': '新文件全文（{n} 行）',
        'diff.ignored': '该文件被 .gitignore 忽略，不参与版本管理',
        'diff.empty': '没有文本差异',
        'diff.parseError': '无法解析差异，请核对 Git 的原始输出。',
        'diff.combined': '联合差异的行号依次对应两侧版本和合并结果。',
        'diff.adds': '{n} 行新增', 'diff.dels': '{n} 行删除',
        'history.title': '提交历史',
        'history.title.git': '提交日志 git log',
        'history.empty': '还没有任何提交',
        'history.viewChanges': '改动明细',
        'history.you': '（你）',
        'history.loadingDetail': '正在读取改动…',
        'history.rollback': '读档',
        'history.rollback.git': 'checkout-index',
        'history.rollbackSave': '读档并新建存档',
        'history.rollbackSave.git': 'checkout-index + commit',
        'actions.save': '保存当前进度（存档）',
        'actions.save.git': '提交 Commit',
        'actions.quickSave': '快速存档',
        'actions.quickSave.git': '一键 Commit',
        'actions.revert': '撤销刚才的修改（回档）',
        'actions.revert.git': '还原 Restore',
        'actions.branch': '创建实验分支（开副本）',
        'actions.branch.git': '新建分支 checkout -b',
        'actions.sync': '同步到远程仓库',
        'actions.sync.git': '同步 pull + push',
        'actions.stash': '收进草稿箱',
        'actions.stash.git': '暂存 stash push',
        'actions.stashPop': '放回项目中',
        'actions.stashPop.git': '取回 stash pop',
        'actions.discard': '丢弃选中修改',
        'actions.discard.git': '丢弃 restore',
        'actions.restore': '恢复选中文件',
        'actions.restore.git': '恢复 restore',
        'actions.unstage': '取消暂存选中',
        'actions.unstage.git': '取消暂存 unstage',
        'actions.stage': '暂存选中',
        'actions.stage.git': '暂存 stage',
        'actions.recoveries': '误操作恢复',
        'actions.recoveries.git': '恢复点 reflog',
        'actions.aiSuggest': 'AI 生成说明',
        'actions.aiSuggestHint': '根据本次变更内容自动生成一句提交说明',
        'actions.moreBranch': '分支操作',
        'branch.label': '当前分支',
        'branch.label.git': 'HEAD',
        'branch.select': '切换分支（切换世界线）',
        'branch.select.git': 'checkout',
        'branch.current': '（当前）',
        'branch.new': '新建分支',
        'branch.new.git': 'checkout -b',
        'branch.merge': '合并分支',
        'branch.merge.git': 'merge',
        'branch.delete': '删除分支',
        'branch.delete.git': 'branch -d',
        'branch.dirtyTitle': '切换前，工作区还有没存档的改动',
        'branch.dirtyBody': '{n} 个文件有改动。先决定这些改动怎么处理，再切到「{name}」。',
        'branch.cleanTitle': '准备切换到「{name}」',
        'branch.cleanBody': '工作区是干净的，可以直接切换。',
        'branch.mode.carry': '带着改动一起切过去',
        'branch.mode.carryHint': '最快；两边文件差异大时可能出现冲突',
        'branch.mode.stash': '先把改动收进草稿箱（推荐）',
        'branch.mode.stashHint': '切过去是干净的，原分支的改动随时能取回',
        'branch.mode.save': '先把改动存成一次存档',
        'branch.mode.saveHint': '把当前进度固定在原分支上，再切走',
        'params.message': '存档说明（留空自动生成）',
        'params.message.git': 'commit -m 说明',
        'params.stashMessage': '草稿备注（留空自动生成）',
        'params.branchName': '分支名',
        'params.branchName.git': 'branch 名',
        'params.branchPh': '例如 try-new-idea',
        'params.pickBranch': '选择分支',
        'params.files': '将作用于勾选的 {n} 个文件',
        'params.noFiles': '未勾选文件时将作用于全部改动',
        'params.needBranch': '请填写分支名',
        'params.needBranchPick': '请先选择分支',
        'params.force': '强制覆盖远程（--force-with-lease）',
        'sync.target': '远程目标分支',
        'sync.plan': '同步到 {branch}',
        'sync.send': '上传到 {branch}',
        'sync.link': '上传并关联 {branch}',
        'sync.force': '确认强制覆盖 {branch}',
        'sync.force.git': '确认强推 {branch}',
        'sync.risk': '高风险。将跳过拉取，用本地历史覆盖远程分支，远端独有的提交可能丢失。目标变化时会停止。',
        'sync.expected': '预期远端提交 {oid}',
        'sync.absent': '目标分支尚不存在，只允许新建。',
        'sync.rebase': '先拉取目标分支的更新，在其上重放本地提交，再上传。',
        'sync.publish': '上传当前分支并建立上游关联。',
        'sync.failed': '无法核实同步目标。请检查当前分支、远程配置和连接后重新预览。',
        'sync.stale': '同步目标或提交已变化，或无法核实远端。请重新预览并确认。',
        'stash.stale': '这条草稿已失效或编号已变化，请从刷新后的列表重新选择。',
        'stash.busy': '草稿箱正在操作，请刷新后重试。',
        'stash.count': '将收起以下 {n} 项，其他文件及其暂存内容保留在原处。',
        'stash.auto': 'Git Save Point 草稿',
        'stash.kept': '改动已放回，未能删除草稿。请核对刷新后的列表，仅重新确认删除，勿重复放回。',
        'stash.retryDrop': '重新确认删除',
        'stash.staged': '含独立暂存快照（{n} 项）',
        'stash.created': '已创建草稿 · {oid}',
        'stash.partialTitle': '草稿已创建，清理待核对',
        'stash.partial': '草稿已创建，清理未完成或无法核实。请在保险箱核对草稿和当前文件，勿重复收起。',
        'stash.replayed': '这次操作已创建草稿，未重复收起。请核对草稿和当前文件。',
        'stash.unknown': '无法核实草稿状态。请先核对草稿和当前文件，勿重复收起。',
        'stash.restoreBoth': '将放回工作版和独立暂存版。当前暂存区有改动或无法安全核对时，保留草稿。',
        'stash.popRisk': '放回成功后将删除这条草稿。需要留下副本时，请选「保留备份」。',
        'stash.keepRisk': '放回后仍保留这条草稿。',
        'stash.changed': '放回后文件或暂存版本已变化，已保留草稿。请核对两版，勿重复放回。',
        'stash.work': '工作区差异',
        'stash.dropRisk': '删除后无法从草稿箱找回这条记录。改动不会放回项目。',
        'stash.index': 'Git 另存的暂存区差异，可能包含当时留在工作区的文件',
        'stash.scope': '下方显示草稿相对原提交的内容。按文件收起时，未选文件和它们的暂存内容保留在原处。',
        'params.input': '需要补充的信息',
        'params.identityName': '你的名字',
        'params.identityEmail': '你的邮箱',
        'config.title': '需要先完成这项设置',
        'config.apply': '保存并重试',
        'config.saving': '保存中…',
        'config.remoteName': '远程名字（默认 origin）',
        'config.remoteUrl': '远程仓库地址（例如 https://github.com/你/仓库.git）',
        'error.identityTitle': 'Git 还不知道该署谁的名字',
        'error.identityBody': '每次存档都要记下"谁改的"。填好名字和邮箱就能继续，只需设置一次（只影响当前仓库）。',
        'error.remoteTitle': '还没告诉 Git 往哪上传',
        'error.remoteBody': '填上远程仓库地址就能上传/拉取。地址通常以 .git 结尾，可以在 GitHub/Gitee 的仓库页面复制。',
        'confirm.title': '操作确认',
        'confirm.execute': '确认执行',
        'confirm.cancel': '再想想',
        'confirm.overwriteMsg': '输入框里已有说明，用 AI 生成的内容替换它吗？',
        'confirm.scriptsTitle': '即将执行的真实 Git 命令',
        'confirm.scriptsShow': '展开命令预览',
        'confirm.scriptsHide': '收起命令预览',
        'confirm.tutor': '这句话的意思',
        'confirm.needInfo': '还差一项信息：{what}',
        'result.ok': '已完成',
        'result.failed': '没有完成',
        'result.recoveryNote': '已自动创建恢复点，可从「保险箱 → 安全恢复点」找回。',
        'result.recoveryFailed': '注意：自动创建回退点失败，本次操作没有安全网。',
        'result.retry': '重试',
        'stash.title': '草稿箱',
        'stash.title.git': '草稿 Stash 列表',
        'stash.saveFirst': '收进草稿箱',
        'stash.hint': '把当前改动先收起来，项目立刻恢复原样；需要时随时一键放回。',
        'stash.pick.all': '全选',
        'stash.pick.count': '已选 {n}/{m}',
        'stash.pick.title': '可收起的改动',
        'stash.pick.note': '只收起勾选的文件，其余留在项目里。',
        'stash.pick.empty': '当前没有可收起的改动。',
        'stash.pick.submit': '收进草稿箱（{n}）',
        'stash.list.title': '草稿清单',
        'stash.list.count': '共 {n} 条',
        'stash.list.more': '查看更早的草稿',
        'stash.list.more.git': '查看更早的 stash',
        'stash.list.failed': '未能读取草稿。',
        'stash.list.empty': '还没有草稿。收起的改动会出现在这里。',
        'stash.anim.project': '当前项目',
        'stash.anim.drafts': '草稿箱',
        'stash.anim.clean': '恢复原样',
        'stash.anim.back': '随时放回',
        'stash.anim.aria': '动画演示：把当前改动收进草稿箱，项目恢复原样；需要时随时放回。',
        'stash.file': '1 个文件',
        'stash.files': '{n} 个文件',
        'stash.preview': '看内容',
        'stash.preview.git': '预览 diff',
        'stash.pop': '放回项目中',
        'stash.pop.git': 'stash pop',
        'stash.apply': '放回项目中（保留备份）',
        'stash.apply.git': 'stash apply',
        'stash.drop': '删掉这条草稿',
        'stash.drop.git': 'stash drop',
        'stash.loading': '读取草稿内容…',
        'stash.back': '返回草稿列表',
        'recovery.title': '安全回退点',
        'recovery.title.git': '恢复点 refs/git-save-point',
        'recovery.empty': '暂无恢复点记录',
        'recovery.manual': '手动保护点',
        'recovery.beforeAI': 'AI 改码前自动保护点',
        'recovery.loadingFailed': '未能刷新恢复点列表。',
        'recovery.inProgress': '无法完整备份正在进行的 Git 操作（{state}）。请先完成或取消该操作。',
        'recovery.restore': '恢复到这个点',
        'recovery.restoring': '恢复中…',
        'recovery.label': '备注',
        'recovery.at': '创建于 {time}',
        'recovery.detail': '看包含的文件',
        'recovery.files': '{n} 个文件',
        'recovery.detailLoading': '读取恢复点内容…',
        'recovery.legacy': '旧版恢复点（stash 快照）',
        'recovery.legacyBytes': '旧恢复点没有保存原始字节。还原后的正文或换行可能与当时不同。',
        'initRepo.busy': '正在开启版本保护…',
        'done.selectedCleared': '',
      },
      en: {
        'tab.title': 'Git Save Point',
        'guide.title': 'Git Save Point',
        'guide.description': 'Visually inspect workspace changes: full file tree, diffs, commit history. Beginner mode drives Git with save/restore wording; command mode shows real Git commands and terms.',
        'banner.pending': '{n} changes',
        'banner.pendingOne': '1 change',
        'banner.pendingShort': '{n} pending',
        'banner.view': 'Expand',
        'banner.undo': 'Undo AI edits',
        'common.loading': 'Loading…',
        'common.refresh': 'Refresh',
        'common.error': 'Something went wrong',
        'common.retry': 'Retry',
        'common.close': 'Close',
        'common.cancel': 'Cancel',
        'common.notRepoTitle': 'This directory is not a Git repository yet',
        'common.notRepoBody': 'Turn on version protection so every agent change can be saved, compared, and undone.',
        'common.initRepo': 'Turn on version protection',
        'common.noChanges': 'Working tree is clean — nothing pending',
        'common.files': '{n} files',
        'common.changedFiles': 'Pending changes',
        'mode.plain': 'Natural language',
        'mode.git': 'Git commands',
        'mode.plainHint': 'Save/restore wording, Git jargon hidden',
        'mode.gitHint': 'Real Git terms and commands',
        'mode.globalHint': 'Global default mode (applies to every page)',
        'mode.pageHint': 'Only this page; switching pages restores the global default',
        'tree.viewAll': 'All files',
        'tree.viewAll.git': 'worktree · all files',
        'tree.viewChanged': 'Changes only',
        'tree.viewChanged.git': 'changed files only',
        'tree.more': 'Click to load directory contents…',
        'tree.empty': 'No files to show',
        'tree.loading': 'Loading…',
        'tree.dirStats': '',
        'status.modified': 'Modified', 'status.added': 'Added', 'status.deleted': 'Deleted',
        'status.untracked': 'Untracked', 'status.renamed': 'Renamed', 'status.conflict': 'Conflict',
        'status.ignored': 'Ignored', 'status.changed': 'Changed', 'status.clean': 'Clean',
        'status.stagedTag': 'Staged', 'status.untrackedTag': 'New',
        'status.unstagedTag': 'Unstaged', 'status.partialTag': 'Partially staged',
        'branch.invalidName': 'Invalid branch name. Edit the name and try again.',
        'status.branch': 'Branch', 'status.ahead': '{n} commits ahead of remote', 'status.behind': '{n} commits behind remote',
        'conflict.title': '{n} file(s) have merge conflicts',
        'conflict.body': 'A conflict means two changes touched the same spot in one file. Git kept both versions and is waiting for you to decide. Nothing is lost — this is not an error.',
        'conflict.steps': 'How to fix: ① open the file(s) marked "Conflict" and find the highlighted <<<<<<< to >>>>>>> block; ② look at both versions, keep what you want (or rewrite), delete the marker lines; ③ come back and "Save progress" — done.',
        'nav.files': 'Files',
        'nav.files.git': 'Worktree',
        'nav.history': 'History',
        'nav.history.git': 'Log',
        'nav.recovery': 'Recovery',
        'nav.recovery.git': 'Recovery points',
        'nav.stash': 'Drafts',
        'nav.stash.git': 'Stash',
        'diff.back': 'Back to workspace',
        'diff.stagedMode': 'Staged comparison',
        'diff.worktreeMode': 'Working-tree comparison',
        'diff.binary': 'Binary file — no text diff available',
        'diff.truncated': 'File too large — showing first 64KB only',
        'diff.newFile': 'Brand-new file — will be saved whole',
        'diff.newFileTitle': 'New file contents ({n} lines)',
        'diff.ignored': 'This file is ignored by .gitignore and not versioned',
        'diff.empty': 'No text differences',
        'diff.parseError': 'Could not parse the diff. Check the raw Git output.',
        'diff.combined': 'Combined diff line numbers show both parents followed by the result.',
        'diff.adds': '{n} lines added', 'diff.dels': '{n} lines deleted',
        'history.title': 'Commit history',
        'history.title.git': 'git log',
        'history.empty': 'No commits yet',
        'history.viewChanges': 'Show changes',
        'history.you': '(you)',
        'history.loadingDetail': 'Loading changes…',
        'history.rollback': 'Load save',
        'history.rollback.git': 'checkout-index',
        'history.rollbackSave': 'Load and create a new save',
        'history.rollbackSave.git': 'checkout-index + commit',
        'actions.save': 'Save progress (checkpoint)',
        'actions.save.git': 'Commit',
        'actions.quickSave': 'Quick save',
        'actions.quickSave.git': 'Commit now',
        'actions.revert': 'Undo recent changes (revert)',
        'actions.revert.git': 'Restore',
        'actions.branch': 'Create experiment branch (copy)',
        'actions.branch.git': 'Branch (checkout -b)',
        'actions.sync': 'Sync with remote',
        'actions.sync.git': 'Pull + push',
        'actions.stash': 'Move to drafts',
        'actions.stash.git': 'Stash push',
        'actions.stashPop': 'Put back into project',
        'actions.stashPop.git': 'Stash pop',
        'actions.discard': 'Discard selected changes',
        'actions.discard.git': 'Restore (discard)',
        'actions.restore': 'Restore selected files',
        'actions.restore.git': 'Restore',
        'actions.unstage': 'Unstage selected',
        'actions.unstage.git': 'Unstage',
        'actions.stage': 'Stage selected',
        'actions.stage.git': 'Stage',
        'actions.recoveries': 'Undo rescue',
        'actions.recoveries.git': 'Recovery points',
        'actions.aiSuggest': 'AI message',
        'actions.aiSuggestHint': 'Generate a commit message from the current changes',
        'actions.moreBranch': 'Branch actions',
        'branch.label': 'Branch',
        'branch.label.git': 'HEAD',
        'branch.select': 'Switch branch',
        'branch.select.git': 'checkout',
        'branch.current': '(current)',
        'branch.new': 'New branch',
        'branch.new.git': 'checkout -b',
        'branch.merge': 'Merge branch',
        'branch.merge.git': 'merge',
        'branch.delete': 'Delete branch',
        'branch.delete.git': 'branch -d',
        'branch.dirtyTitle': 'Unsaved changes — decide before switching',
        'branch.dirtyBody': '{n} files changed. Choose what to do with them, then switch to "{name}".',
        'branch.cleanTitle': 'Switching to "{name}"',
        'branch.cleanBody': 'The working tree is clean — you can switch directly.',
        'branch.mode.carry': 'Bring the changes along',
        'branch.mode.carryHint': 'Fastest; may conflict when branches differ a lot',
        'branch.mode.stash': 'Move them to drafts first (recommended)',
        'branch.mode.stashHint': 'Target branch stays clean; changes are one click away',
        'branch.mode.save': 'Save them as a checkpoint first',
        'branch.mode.saveHint': 'Fixes the current progress on this branch, then switches',
        'params.message': 'Checkpoint message (blank = auto)',
        'params.message.git': 'commit -m message',
        'params.stashMessage': 'Draft note (blank = auto)',
        'params.branchName': 'Branch name',
        'params.branchName.git': 'branch name',
        'params.branchPh': 'e.g. try-new-idea',
        'params.pickBranch': 'Pick a branch',
        'params.files': 'Will affect {n} selected files',
        'params.noFiles': 'No files selected — affects all changes',
        'params.needBranch': 'Please enter a branch name',
        'params.needBranchPick': 'Please pick a branch first',
        'params.force': 'Force overwrite remote (--force-with-lease)',
        'sync.target': 'Remote target branch',
        'sync.plan': 'Sync to {branch}',
        'sync.send': 'Push to {branch}',
        'sync.link': 'Push and link {branch}',
        'sync.force': 'Confirm overwrite of {branch}',
        'sync.force.git': 'Confirm force push to {branch}',
        'sync.risk': 'High risk. This skips the pull and replaces remote history. Commits unique to the remote branch may be lost. A changed target will stop the push.',
        'sync.expected': 'Expected remote commit {oid}',
        'sync.absent': 'The branch does not exist yet. Only creation is allowed.',
        'sync.rebase': 'Pull the target branch, replay local commits on top of it, then push.',
        'sync.publish': 'Push the current branch and set its upstream.',
        'sync.failed': 'Cannot verify the target. Check your local branch, remote settings and connection, then preview again.',
        'sync.stale': 'The target or commit changed, or the remote could not be verified. Review a new preview before confirming.',
        'stash.stale': 'This draft expired or its number changed. Select it again from the refreshed list.',
        'stash.busy': 'Another draft operation is in progress. Refresh and try again.',
        'stash.count': 'Stash these {n} paths. Other files and their staged changes stay in place.',
        'stash.auto': 'Git Save Point draft',
        'stash.kept': 'Changes were restored, but the drop did not finish. Check the refreshed list and confirm only the drop. Do not apply again.',
        'stash.retryDrop': 'Review drop',
        'stash.staged': 'Includes staged snapshot ({n})',
        'stash.created': 'Draft created · {oid}',
        'stash.partialTitle': 'Draft created. Review cleanup',
        'stash.partial': 'Draft created. Cleanup is incomplete or unverified. Check the draft in the Vault and compare your files before taking further action.',
        'stash.replayed': 'This request already created a draft. No duplicate was created. Review the draft and current files.',
        'stash.unknown': 'Could not verify the draft. Check the list and your files before taking further action.',
        'stash.restoreBoth': 'Restore both working and staged versions. If the index has changes or verification fails, the draft will be kept.',
        'stash.popRisk': 'A successful restore deletes this draft. Choose “keep backup” to retain a copy.',
        'stash.keepRisk': 'The draft stays in the list after restore.',
        'stash.changed': 'Files or staged versions changed after restore. The draft was kept. Review both versions before taking another action.',
        'stash.work': 'Working tree changes',
        'stash.dropRisk': 'This permanently removes the draft from the list without restoring its changes.',
        'stash.index': 'Staged changes saved by Git. Some files may have stayed in the project.',
        'stash.scope': 'Changes are shown against the original commit. When you stash selected files here, other files and their staged changes stay in place.',
        'params.input': 'Needs more information',
        'params.identityName': 'Your name',
        'params.identityEmail': 'Your email',
        'config.title': 'One setting is needed first',
        'config.apply': 'Save and retry',
        'config.saving': 'Saving…',
        'config.remoteName': 'Remote name (default origin)',
        'config.remoteUrl': 'Remote URL (e.g. https://github.com/you/repo.git)',
        'error.identityTitle': 'Git does not know who you are yet',
        'error.identityBody': 'Every checkpoint records who made it. Set a name and email once (per repository) and continue.',
        'error.remoteTitle': 'Git does not know where to upload',
        'error.remoteBody': 'Add a remote URL to push and pull. It usually ends with .git — copy it from the GitHub/Gitee repository page.',
        'confirm.title': 'Confirm action',
        'confirm.execute': 'Execute',
        'confirm.cancel': 'Let me think',
        'confirm.overwriteMsg': 'The message box already has text — replace it with the AI suggestion?',
        'confirm.scriptsTitle': 'Real Git commands to run',
        'confirm.scriptsShow': 'Show command preview',
        'confirm.scriptsHide': 'Hide command preview',
        'confirm.tutor': 'What this means',
        'confirm.needInfo': 'Missing information: {what}',
        'result.ok': 'Done',
        'result.failed': 'Not completed',
        'result.recoveryNote': 'A recovery point was created. Find it in the Vault under Recovery points.',
        'result.recoveryFailed': 'Warning: creating the safety snapshot failed; this action has no safety net.',
        'result.retry': 'Retry',
        'stash.title': 'Drafts',
        'stash.title.git': 'Stash list',
        'stash.saveFirst': 'Move to drafts',
        'stash.hint': 'Set your changes aside to restore a clean workspace, and bring them back anytime.',
        'stash.pick.all': 'Select all',
        'stash.pick.count': '{n}/{m} selected',
        'stash.pick.title': 'Changes to stash',
        'stash.pick.note': 'Only checked files move to drafts; the rest stay in the project.',
        'stash.pick.empty': 'No changes to set aside right now.',
        'stash.pick.submit': 'Move to drafts ({n})',
        'stash.list.title': 'Draft list',
        'stash.list.count': '{n} total',
        'stash.list.more': 'Show older drafts',
        'stash.list.more.git': 'Show older stashes',
        'stash.list.failed': 'Could not read drafts.',
        'stash.list.empty': 'No drafts yet. Stashed changes will show up here.',
        'stash.anim.project': 'Project',
        'stash.anim.drafts': 'Drafts',
        'stash.anim.clean': 'Clean again',
        'stash.anim.back': 'Back anytime',
        'stash.anim.aria': 'Animation: changes go into the drafts box to restore a clean workspace, and come back anytime.',
        'stash.file': '1 file',
        'stash.files': '{n} files',
        'stash.preview': 'Preview',
        'stash.preview.git': 'preview diff',
        'stash.pop': 'Put back into project',
        'stash.pop.git': 'stash pop',
        'stash.apply': 'Put back into project (keep backup)',
        'stash.apply.git': 'stash apply',
        'stash.drop': 'Drop this draft',
        'stash.drop.git': 'stash drop',
        'stash.loading': 'Reading draft…',
        'stash.back': 'Back to drafts',
        'recovery.title': 'Safety snapshots',
        'recovery.title.git': 'recovery points',
        'recovery.empty': 'No snapshots recorded yet',
        'recovery.manual': 'Manual recovery point',
        'recovery.beforeAI': 'Before AI edits',
        'recovery.loadingFailed': 'Could not refresh the recovery list.',
        'recovery.inProgress': 'A backup cannot preserve the Git operation in progress ({state}). Finish or abort it first.',
        'recovery.restore': 'Restore to this point',
        'recovery.restoring': 'Restoring…',
        'recovery.label': 'Note',
        'recovery.at': 'Created {time}',
        'recovery.detail': 'Show files',
        'recovery.files': '{n} files',
        'recovery.detailLoading': 'Reading snapshot…',
        'recovery.legacy': 'Legacy (stash) snapshot',
        'recovery.legacyBytes': 'This older snapshot lacks the original bytes. Restored text or line endings may differ.',
        'initRepo.busy': 'Enabling version protection…',
        'done.selectedCleared': '',
      },
    }


    // ── 阶段 3 新增文案（冲突解决 / AI 诊断 / 自动检查点 / 自然语言指令）──────
    Object.assign(DICTS.zh, {
      'nl.placeholder': '用一句话说说你想做什么，例如「存个档」「开个实验分支叫 test-ui」',
      'nl.preview': '预览',
      'nl.run': '就这么做',
      'nl.cancel': '取消',
      'nl.example1': '存个档',
      'nl.example2': '开个实验分支叫 try-ui',
      'nl.example3': '撤销刚才的改动',
      'nl.unknown': '这条指令超出了本地单步快捷词范围，可以换个简单说法，或直接交给 AI 助手帮你处理。',
      'nl.complex': '这句话包含筛选/排除等需要智能判断的步骤，本地快捷指令无法单独完成，建议直接交给 AI 助手处理。',
      'nl.askAi': '交给 AI 助手帮我做',
      'nl.failed': '指令没能解析，请检查后重试',
      'nl.title': '自然语言指令',
      'nl.danger': '这条指令会改动文件，执行前请看一遍下面的真实命令。',
      'nl.needInput': '这条指令还缺点信息，我先打开确认卡片让你补全。',
      'conflict.resolveTitle': '这个文件有 {n} 处冲突，挑一边保留即可',
      'conflict.unclosed': '第 {n} 行开始的冲突缺少结束标记 >>>>>>>。请先在编辑器里检查并补全标记。',
      'conflict.block': '冲突 {n}',
      'conflict.oursLabel': '我的',
      'conflict.theirsLabel': '对方',
      'conflict.baseLabel': '共同祖先',
      'conflict.keepOurs': '保留我的',
      'conflict.keepTheirs': '保留对方的',
      'conflict.keepBoth': '两边都留',
      'conflict.keepAllOurs': '全部保留我的',
      'conflict.keepAllTheirs': '全部保留对方的',
      'conflict.upstream': '上游版本',
      'conflict.local': '正在重放的本地提交',
      'conflict.keepUpstream': '保留上游版本',
      'conflict.keepLocal': '保留正在重放的本地提交',
      'conflict.keepAllUpstream': '全部保留上游版本',
      'conflict.keepAllLocal': '全部保留正在重放的本地提交',
      'conflict.emptySide': '（此侧无内容）',
      'conflict.stale': '文件或建议已变化。请核对当前内容，重新获取 AI 建议。',
      'conflict.locked': 'Git 索引已锁定，未写入文件，也未暂存。请等其他 Git 操作完成后再试。',
      'conflict.retryLocked': '文件已写入，冲突标记已清除，仍未暂存。Git 索引已锁定，请稍后重试。',
      'conflict.retryChanged': '文件已写入，但暂存区发生变化。已停止重试，请核对暂存内容。',
      'conflict.progress': '本轮已写入 {n} 块，剩余 {remaining} 块，未暂存。可继续处理剩余冲突。',
      'conflict.staged': '已写入文件，冲突标记已清除，Git 已暂存。',
      'conflict.stageFailed': '已写入文件，冲突标记已清除，Git 未暂存。',
      'conflict.retry': '重试暂存',
      'conflict.retry.git': '重试 git add',
      'conflict.backup': '冲突原文备份保存在 {path}',
      'conflict.aiDoctor': '让 AI 帮我解决',
      'conflict.noBlocks': '这个文件里没有冲突标记了',
      'diagnose.button': '发给 AI 诊断',
      'diagnose.sent': '已把上下文发给当前会话，切回对话就能看到 AI 的分析',
      'diagnose.copied': '当前会话不可直接写入，提示词已复制到剪贴板，粘贴到对话框即可',
      'diagnose.selectAll': '当前会话不可直接写入，请复制下面的提示词到对话框',
      'diagnose.failed': '诊断请求失败，请稍后重试',
      'config.autoCheckpoint': 'AI 改代码前自动存档',
      'config.autoCheckpointHint': '每轮 AI 首次写入前尝试备份，失败时 AI 仍会继续。',
      'config.on': '已开启',
      'config.off': '已关闭',
      'recovery.source.agent': 'AI 自动',
      'recovery.source.manual': '手动',
      'recovery.source.auto': '操作前兜底',
      'live.on': '实时同步中',
      'live.off': '低频同步中',
    })
    Object.assign(DICTS.en, {
      'nl.placeholder': 'Say what you want, e.g. "save my work" or "new branch called test-ui"',
      'nl.preview': 'Preview',
      'nl.run': 'Do it',
      'nl.cancel': 'Cancel',
      'nl.example1': 'save my work',
      'nl.example2': 'new branch called try-ui',
      'nl.example3': 'undo my last change',
      'nl.unknown': "That goes beyond local single-step shortcuts — try rephrasing, or hand it to the AI assistant.",
      'nl.complex': 'This request needs smart filtering or multi-step judgement beyond a single Git command — hand it to the AI assistant.',
      'nl.askAi': 'Ask AI assistant to do this',
      'nl.failed': 'Could not parse that instruction',
      'nl.title': 'Plain-language command',
      'nl.danger': 'This will touch files — read the real command below first.',
      'nl.needInput': 'A few details are missing; opening the confirm card for you.',
      'conflict.resolveTitle': '{n} conflict(s) in this file — pick a side to keep',
      'conflict.unclosed': 'The conflict starting on line {n} is missing its >>>>>>> end marker. Check the file in your editor before resolving it.',
      'conflict.block': 'Conflict {n}',
      'conflict.oursLabel': 'Mine',
      'conflict.theirsLabel': 'Theirs',
      'conflict.baseLabel': 'Common ancestor',
      'conflict.keepOurs': 'Keep mine',
      'conflict.keepTheirs': 'Keep theirs',
      'conflict.keepBoth': 'Keep both',
      'conflict.keepAllOurs': 'Keep all mine',
      'conflict.keepAllTheirs': 'Keep all theirs',
      'conflict.upstream': 'Upstream version',
      'conflict.local': 'Local commit being replayed',
      'conflict.keepUpstream': 'Keep upstream version',
      'conflict.keepLocal': 'Keep local commit being replayed',
      'conflict.keepAllUpstream': 'Keep all upstream changes',
      'conflict.keepAllLocal': 'Keep all changes from the local commit being replayed',
      'conflict.emptySide': '(Empty side)',
      'conflict.stale': 'The file or proposal changed. Check the current contents and request fresh AI suggestions.',
      'conflict.locked': 'The Git index is locked. Nothing was written or staged. Retry after the other Git operation finishes.',
      'conflict.retryLocked': 'File written and conflict markers cleared. File not staged. The Git index is locked. Retry later.',
      'conflict.retryChanged': 'File written. The index changed before staging could be retried. Check the staged contents.',
      'conflict.progress': 'Wrote {n} block(s). {remaining} remaining. File not staged. Continue resolving the remaining blocks.',
      'conflict.staged': 'File written, conflict markers cleared and file staged.',
      'conflict.stageFailed': 'File written and conflict markers cleared. File not staged.',
      'conflict.retry': 'Retry staging',
      'conflict.retry.git': 'Retry git add',
      'conflict.backup': 'Backup of the conflicted file saved to {path}',
      'conflict.aiDoctor': 'Ask AI to fix it',
      'conflict.noBlocks': 'No conflict markers left in this file',
      'diagnose.button': 'Ask AI to diagnose',
      'diagnose.sent': 'Context sent to this session — switch back to the chat to see it',
      'diagnose.copied': 'Session injection unavailable; prompt copied to clipboard',
      'diagnose.selectAll': 'Session injection unavailable; copy the prompt below',
      'diagnose.failed': 'Diagnose request failed',
      'config.autoCheckpoint': 'Snapshot before the AI edits',
      'config.autoCheckpointHint': 'Try to back up before the first edit of each turn. The AI continues if backup fails.',
      'config.on': 'on',
      'config.off': 'off',
      'recovery.source.agent': 'AI auto',
      'recovery.source.manual': 'manual',
      'recovery.source.auto': 'pre-action',
      'live.on': 'live',
      'live.off': 'low-frequency',
    })

    Object.assign(DICTS.zh, {
      'dir.title': '选择要管理的仓库目录',
      'dir.hint': '仓库在下一级？点进子目录，选中它就是当前要管理的仓库。',
      'dir.hintGit': 'Pick the repository directory to manage from this panel.',
      'dir.up': '上一级',
      'dir.use': '管理这个目录',
      'dir.initHere': '在这里开启版本保护',
      'dir.initHereName': '在「{name}」里开启版本保护',
      'dir.loading': '正在读取目录…',
      'dir.empty': '这里没有子目录',
      'dir.repo': 'Git 仓库',
      'dir.switch': '切换目录',
      'dir.changeRepo': '更换代码仓',
    'dir.managing': '正在管理',
    'dir.currentUnit': '个文件',
      'dir.root': '工作区',
      'dir.current': '当前仓库',
      'dir.found': '这个目录下发现 {n} 个仓库',
      'dir.notRepo': '这个目录还不是仓库，可以就地开启版本保护',
      'dir.enter': '进入',
      'dir.rootBack': '回到工作区根',
      'dir.clearSel': '取消选中',
      'dir.picked': '已切换到 {name}',
      'common.failed': '操作没成功，稍后再试一次',
    })

    // 工作台与详情视图的文案，.git 后缀用于命令模式。
    Object.assign(DICTS.zh, {
      'home.back': '返回工作区',
      'home.back.git': '返回工作区',
      'home.save.title': '核心存档',
      'home.save.quick': '一键快速存档',
      'home.save.quick.git': 'git add -A && git commit',
      'home.save.quickSub': '把 {n} 处改动打包存档',
      'home.save.quickSub.git': '暂存全部并提交',
      'home.save.message': '写说明存档',
      'home.save.message.git': 'git commit -m "说明"',
      'home.save.messageSub': '自己写一句这次改了什么',
      'home.save.messageSub.git': '带说明提交',
      'home.save.none': '当前没有需要存档的改动',
      'home.save.noneSub': '有改动时才可用',
      'home.hero.clean': '工作区干净，安心继续',
      'home.hero.changed': '{n} 处改动待存档',
      'home.hero.conflicts': '{n} 个冲突',
      'home.legend': '箭头按钮打开对应页面',
      'home.view.title': '查看与时光机',
      'home.files': '改动文件',
      'home.files.git': 'git status',
      'home.files.sub': '挑文件、看差异、精细存档',
      'home.files.sub.git': '工作树与差异',
      'home.history': '版本树 / 历史读档',
      'home.history.git': 'git log --graph',
      'home.history.sub': '回到任意一次存档',
      'home.history.sub.git': '提交图与回档',
      'home.branch.title': '分支与云端',
      'home.branches': '分支管理',
      'home.branches.git': 'git branch',
      'home.branches.sub': '当前 {branch} · 共 {n} 个分支',
      'home.branches.sub.git': '{n} 个本地分支',
      'home.sync': '同步远程',
      'home.sync.git': 'git pull && git push',
      'home.sync.sub': '拉取远程并推送本地',
      'home.sync.sub.git': '拉取后推送',
      'home.sync.badge': '待推送 {a}，待拉取 {b}',
      'home.ai.title': 'AI 助手',
      'home.ai': 'AI 一句话操作',
      'home.ai.git': '自然语言转 Git 命令',
      'home.ai.sub': '说人话，帮你生成并执行 Git 操作',
      'home.ai.sub.git': '把一句话翻译成命令',
      'home.aux.title': '辅助与安全网',
      'home.stash': '草稿箱',
      'home.stash.git': 'git stash',
      'home.stash.sub': '改动先收起，随时能放回',
      'home.recovery': '安全恢复点',
      'home.recovery.git': 'Git Save Point checkpoint',
      'home.recovery.sub': '误操作后的后悔药',
      'home.revert': '撤回改动',
      'home.revert.git': 'git restore .',
      'home.revert.sub': '仅恢复已跟踪文件；未跟踪新文件请到改动文件勾选',
      'home.settings': '保护设置',
      'home.settings.git': 'git config',
      'home.settings.sub': '自动保护与身份配置',
      'home.conflict.title': '先处理冲突，再继续存档',
      'home.conflict.btn': '处理 {n} 个冲突文件',
      'home.conflict.btn.git': 'git status --short',
      'home.page.files': '改动文件',
      'home.page.files.git': '工作树 Worktree',
      'home.page.history': '版本树 / 历史读档',
      'home.page.history.git': '提交日志 Log',
      'home.page.branches': '分支管理',
      'home.page.branches.git': '分支 Branch',
      'home.page.nl': 'AI 一句话操作',
      'home.page.nl.git': '自然语言指令',
      'home.page.stash': '草稿箱',
      'home.page.stash.git': '草稿 Stash',
      'home.page.recovery': '安全恢复点',
      'home.page.recovery.git': '恢复点 Recovery',
      'home.page.settings': '保护设置',
      'home.page.settings.git': '配置 Config',
      'home.files.smallSave': '快速存档',
      'home.files.smallSave.git': '一键 Commit',
      'home.files.smallStash': '收进草稿箱',
      'home.files.smallStash.git': 'stash push',
      'home.files.sel': '已选 {n} 个文件',
      'home.files.stage': '加入待存档',
      'home.files.stage.git': 'git add',
      'home.files.unstage': '移出',
      'home.files.unstage.git': 'reset --',
      'home.files.restore': '恢复旧版',
      'home.files.restore.git': 'restore 旧版',
      'home.files.discard': '丢弃改动',
      'home.files.discard.git': 'restore 丢弃',
      'home.files.ignoredHint': '请先取消勾选已忽略的文件，再恢复或丢弃改动。',
      'home.files.none': '没有改动，工作区是干净的',
      'home.branch.current': '当前分支',
      'home.branch.others': '其他分支',
      'home.branch.switch': '切换',
      'home.branch.switch.git': 'checkout',
      'home.branch.none': '没有其他分支',
      'home.branch.new': '新建分支',
      'home.branch.new.git': 'checkout -b',
      'home.branch.merge': '合并分支',
      'home.branch.merge.git': 'merge',
      'home.branch.delete': '删除分支',
      'home.branch.delete.git': 'branch -d',
      'home.stash.add': '收进草稿箱',
      'home.recovery.add': '手动拍保护点',
      'home.nl.quick.save': '存个档',
      'home.nl.quick.save.git': 'stage + commit',
      'home.nl.quick.branch': '新建分支',
      'home.nl.quick.branch.git': 'branch',
      'home.nl.quick.sync': '同步远程',
      'home.nl.quick.sync.git': 'pull + push',
      'home.nl.quick.stash': '先收进草稿箱',
      'home.nl.quick.stash.git': 'stash',
      'home.settings.autoTitle': 'AI 改文件前自动拍保护点',
      'home.settings.autoHint': '仅对当前工作树生效。每轮首次写入前尝试备份，失败时 AI 仍会继续。',
      'home.guard.failed': '自动备份失败，AI 仍会继续。本轮没有可用的撤回起点。{reason}',
      'home.guard.disabled': '本轮写入前自动保护已关闭，未备份。',
      'home.guard.uncertain': '无法确认本轮 AI 改动的起点。请在保险箱查看已有恢复点。',
      'home.guard.pending': '正在备份本轮 AI 改动前的文件…',
      'home.settings.identity': '配置提交身份',
      'home.settings.identity.git': 'git config user.name/email',
      'home.settings.identityHint': '设置提交作者的名字与邮箱',
      'home.settings.remote': '配置远程地址',
      'home.settings.remote.git': 'git remote set-url',
      'home.settings.remoteHint': '设置 origin 仓库 URL',
      'home.settings.repo': '更换代码仓',
      'home.settings.repo.git': '切换工作目录',
      'home.settings.repoHint': '切换到另一个文件夹',
      'home.save.ai': 'AI 智能存档',
      'home.save.ai.git': 'AI 分析改动并 commit',
      'home.save.aiSub': 'AI 写简介 · 自动判断是否分多笔提交',
      'home.save.aiSub.git': 'AI 生成说明并按职责拆分',
      'home.ai.review': 'AI 审查改动',
      'home.ai.review.git': 'AI review diff',
      'home.ai.reviewSub': '先挑毛病，再决定存不存',
      'home.ai.reviewSub.git': '审查当前差异',
      'home.conflict.ai': '让 AI 给出解决选项',
      'home.conflict.ai.git': 'AI 冲突建议',
      'home.conflict.aiSub': '逐块给建议，你确认后才写入',
      'home.guard.title': 'AI 改码前已自动备份 · {time}',
      'home.guard.restore': '退回 AI 改码前',
      'home.guard.confirmTitle': '退回 AI 改码前？',
      'home.guard.confirmBody': '保护点：{label}',
      'home.guard.safe': '放心：还原前会先备份当前状态',
      'home.guard.confirm': '确认退回',
      'home.guard.cancel': '取消',
      'home.files.smallAi': 'AI 智能存档',
      'home.files.smallAi.git': 'AI commit',
      'agent.queued': '已交给 AI 分析，方案生成后会自动弹在此处…',
      'agent.restored': '已退回 AI 改码前。',
      'agent.actionDone': '已按 AI 的方案执行完成。',
      'agent.restoreFailed': '退回失败，请稍后重试。',
      'proposal.title': 'AI 待确认方案',
      'proposal.count': '{n} 条',
      'proposal.close': '关闭',
      'proposal.ignore': '忽略',
      'proposal.expand': '展开 {n} 个文件',
      'proposal.collapse': '收起文件',
      'proposal.commits.title': 'AI 智能存档方案',
      'proposal.commits.split': '建议拆成 {n} 笔提交',
      'proposal.commits.single': '合并为 1 笔提交',
      'proposal.commits.group': '第 {n} 笔',
      'proposal.commits.messagePh': '提交说明',
      'proposal.commits.files': '{n} 个文件',
      'proposal.commits.one': '单独提交',
      'proposal.commits.one.git': 'commit 这一组',
      'proposal.commits.exclude': '建议排除的临时文件',
      'proposal.commits.excludeHint': '请核对已选分组里的文件。忽略规则只对未跟踪文件生效。',
      'proposal.commits.gitignore': '追加到 .gitignore',
      'proposal.commits.gitignoreDone': '已写入 .gitignore',
      'proposal.commits.apply': '按顺序一键提交已选 {n} 笔',
      'proposal.commits.apply.git': '依次 git add + commit',
      'proposal.commits.none': '请至少勾选一笔提交。',
      'proposal.commits.done': '已提交 {n} 笔。',
      'proposal.commits.partial': '还剩 {n} 组，已保留在方案中。',
      'proposal.conflict.title': 'AI 冲突解决建议',
      'proposal.conflict.path': '文件：{path}',
      'proposal.conflict.count': 'AI 已给出 {n} 个冲突块的选项',
      'proposal.conflict.view': '去查看并逐块对比',
      'proposal.conflict.view.git': '查看冲突文件',
      'proposal.conflict.apply': '一键采纳全部 AI 建议',
      'proposal.conflict.apply.git': '写入全部冲突决策',
      'proposal.action.title': 'AI 提议执行操作',
      'proposal.action.reason': 'AI 理由：{text}',
      'proposal.action.danger': '这是高危操作，执行前请再确认。',
      'proposal.action.needInput': '去补充并确认',
      'proposal.action.needInput.git': '补全参数后执行',
      'proposal.action.apply': '批准执行',
      'proposal.action.apply.git': '执行计划',
      'proposal.action.ignore': '忽略',
      'proposal.action.cmd': '将执行',
      'diff.aiSuggest': '让 AI 给出解决选项',
      'diff.aiSuggest.git': 'AI 冲突选项',
      'diff.aiRecommend': 'AI 推荐：{choice}',
      'diff.aiReason': '理由：{text}',
      'diff.aiCustom': 'AI 融合后的代码',
      'diff.aiAccept': '采纳此块',
      'diff.aiAcceptAll': '一键采纳全部 AI 建议',
      'diff.choice.ours': '保留我的',
      'diff.choice.theirs': '保留对方',
      'diff.choice.both': '两者都留',
      'diff.choice.base': '保留原始',
      'diff.choice.custom': '融合代码',
      'save.aiExplain': '让 AI 讲讲这次存档',
      'save.aiExplain.git': 'AI explain commit',
      'action.aiMessage': '让 AI 看代码写简介',
      'action.aiMessageHint': '把本次改动交给 AI，生成一句提交说明',
      'banner.proposals': 'AI 有 {n} 条待确认方案',
      'banner.proposalsShort': 'AI {n} 条待确认',
    })
    Object.assign(DICTS.en, {
      'dir.title': 'Choose the repository directory',
      'dir.hint': 'Repository one level down? Step into the folder and pick it.',
      'dir.hintGit': 'Pick the repository directory to manage from this panel.',
      'dir.up': 'Up',
      'dir.use': 'Manage this directory',
      'dir.initHere': 'Start version protection here',
      'dir.initHereName': 'Start protection in “{name}”',
      'dir.loading': 'Reading directory…',
      'dir.empty': 'No subdirectories here',
      'dir.repo': 'Git repo',
      'dir.switch': 'Switch directory',
      'dir.changeRepo': 'Switch repo',
    'dir.managing': 'Managing',
    'dir.currentUnit': 'files',
      'dir.root': 'workspace',
      'dir.current': 'current',
      'dir.found': '{n} repositories found here',
      'dir.notRepo': 'This folder is not a repository yet — you can start protection here',
      'dir.enter': 'open',
      'dir.rootBack': 'Back to workspace',
      'dir.clearSel': 'clear',
      'dir.picked': 'Switched to {name}',
      'common.failed': 'That did not work — please try again',
    })
    Object.assign(DICTS.en, {
      'home.back': 'Back to workspace',
      'home.back.git': 'Back to workspace',
      'home.save.title': 'Save',
      'home.save.quick': 'Quick save',
      'home.save.quick.git': 'git add -A && git commit',
      'home.save.quickSub': 'Pack {n} changes into one save',
      'home.save.quickSub.git': 'Stage everything and commit',
      'home.save.message': 'Save with a message',
      'home.save.message.git': 'git commit -m "message"',
      'home.save.messageSub': 'Write what changed this time',
      'home.save.messageSub.git': 'Commit with your own message',
      'home.save.none': 'Nothing to save right now',
      'home.save.noneSub': 'Available once there are changes',
      'home.hero.clean': 'Working tree is clean — carry on',
      'home.hero.changed': '{n} changes to save',
      'home.hero.conflicts': '{n} conflicts',
      'home.legend': 'Arrow buttons open their page',
      'home.view.title': 'Inspect & time machine',
      'home.files': 'Changed files',
      'home.files.git': 'git status',
      'home.files.sub': 'Pick files, read diffs, fine-grained saves',
      'home.files.sub.git': 'Worktree and diffs',
      'home.history': 'History / restore a save',
      'home.history.git': 'git log --graph',
      'home.history.sub': 'Go back to any save',
      'home.history.sub.git': 'Commit graph and restore',
      'home.branch.title': 'Branches & cloud',
      'home.branches': 'Branches',
      'home.branches.git': 'git branch',
      'home.branches.sub': 'Current {branch} · {n} branches',
      'home.branches.sub.git': '{n} local branches',
      'home.sync': 'Sync remote',
      'home.sync.git': 'git pull && git push',
      'home.sync.sub': 'Pull from remote, then push',
      'home.sync.sub.git': 'Pull, then push',
      'home.sync.badge': '{a} ahead, {b} behind',
      'home.ai.title': 'AI assistant',
      'home.ai': 'One sentence to Git',
      'home.ai.git': 'Natural language to Git commands',
      'home.ai.sub': 'Say it in plain words; Git Save Point plans and runs it',
      'home.ai.sub.git': 'Translate a sentence into commands',
      'home.aux.title': 'Helpers & safety net',
      'home.stash': 'Drafts',
      'home.stash.git': 'git stash',
      'home.stash.sub': 'Tuck changes away, bring them back anytime',
      'home.recovery': 'Recovery points',
      'home.recovery.git': 'Git Save Point checkpoint',
      'home.recovery.sub': 'Your undo button for mistakes',
      'home.revert': 'Revert changes',
      'home.revert.git': 'git restore .',
      'home.revert.sub': 'Tracked files only; pick untracked files in Changed files',
      'home.settings': 'Protection settings',
      'home.settings.git': 'git config',
      'home.settings.sub': 'Auto protection and identity',
      'home.conflict.title': 'Resolve conflicts before saving',
      'home.conflict.btn': 'Resolve {n} conflicted files',
      'home.conflict.btn.git': 'git status --short',
      'home.page.files': 'Changed files',
      'home.page.files.git': 'Worktree',
      'home.page.history': 'History / restore a save',
      'home.page.history.git': 'Commit log',
      'home.page.branches': 'Branches',
      'home.page.branches.git': 'Branch',
      'home.page.nl': 'One sentence to Git',
      'home.page.nl.git': 'Natural-language command',
      'home.page.stash': 'Drafts',
      'home.page.stash.git': 'Stash',
      'home.page.recovery': 'Recovery points',
      'home.page.recovery.git': 'Recovery',
      'home.page.settings': 'Protection settings',
      'home.page.settings.git': 'Config',
      'home.files.smallSave': 'Quick save',
      'home.files.smallSave.git': 'Quick commit',
      'home.files.smallStash': 'Move to drafts',
      'home.files.smallStash.git': 'stash push',
      'home.files.sel': '{n} files selected',
      'home.files.stage': 'Add to save',
      'home.files.stage.git': 'git add',
      'home.files.unstage': 'Remove',
      'home.files.unstage.git': 'reset --',
      'home.files.restore': 'Restore old version',
      'home.files.restore.git': 'restore old version',
      'home.files.discard': 'Discard changes',
      'home.files.discard.git': 'restore discard',
      'home.files.ignoredHint': 'Deselect ignored files before restoring or discarding changes.',
      'home.files.none': 'No changes — the working tree is clean',
      'home.branch.current': 'Current branch',
      'home.branch.others': 'Other branches',
      'home.branch.switch': 'Switch',
      'home.branch.switch.git': 'checkout',
      'home.branch.none': 'No other branches',
      'home.branch.new': 'New branch',
      'home.branch.new.git': 'checkout -b',
      'home.branch.merge': 'Merge branch',
      'home.branch.merge.git': 'merge',
      'home.branch.delete': 'Delete branch',
      'home.branch.delete.git': 'branch -d',
      'home.stash.add': 'Move to drafts',
      'home.recovery.add': 'Take recovery point',
      'home.nl.quick.save': 'Save it',
      'home.nl.quick.save.git': 'stage + commit',
      'home.nl.quick.branch': 'New branch',
      'home.nl.quick.branch.git': 'branch',
      'home.nl.quick.sync': 'Sync remote',
      'home.nl.quick.sync.git': 'pull + push',
      'home.nl.quick.stash': 'Move to drafts first',
      'home.nl.quick.stash.git': 'stash',
      'home.settings.autoTitle': 'Auto recovery point before AI edits',
      'home.settings.autoHint': 'Applies to this working tree. The AI continues if the backup before its first edit of a turn fails.',
      'home.guard.failed': 'Automatic backup failed. The AI can continue, but undo is unavailable for this turn. {reason}',
      'home.guard.disabled': 'Automatic protection is off for this turn. No backup was taken.',
      'home.guard.uncertain': 'Cannot verify the start of this AI turn. Check the Vault for recovery points.',
      'home.guard.pending': 'Backing up before the first AI edit…',
      'home.settings.identity': 'Commit identity',
      'home.settings.identity.git': 'git config user.name/email',
      'home.settings.identityHint': 'Set the author name and email for commits',
      'home.settings.remote': 'Remote URL',
      'home.settings.remote.git': 'git remote set-url',
      'home.settings.remoteHint': 'Set the origin repository URL',
      'home.settings.repo': 'Change repository',
      'home.settings.repo.git': 'Change working directory',
      'home.settings.repoHint': 'Switch to another folder',
      'home.save.ai': 'AI smart save',
      'home.save.ai.git': 'AI analyse + commit',
      'home.save.aiSub': 'AI message · decides one or several commits',
      'home.save.aiSub.git': 'AI message and commit split',
      'home.ai.review': 'AI review changes',
      'home.ai.review.git': 'AI review diff',
      'home.ai.reviewSub': 'Find problems before you save',
      'home.ai.reviewSub.git': 'Review the current diff',
      'home.conflict.ai': 'Let AI suggest resolutions',
      'home.conflict.ai.git': 'AI conflict options',
      'home.conflict.aiSub': 'Per-block options; nothing changes until you confirm',
      'home.guard.title': 'Auto backup before AI edits · {time}',
      'home.guard.restore': 'Back to pre-AI state',
      'home.guard.confirmTitle': 'Return to the pre-AI state?',
      'home.guard.confirmBody': 'Recovery point: {label}',
      'home.guard.safe': 'Safe: the current state is backed up first',
      'home.guard.confirm': 'Confirm restore',
      'home.guard.cancel': 'Cancel',
      'home.files.smallAi': 'AI smart save',
      'home.files.smallAi.git': 'AI commit',
      'agent.queued': 'Sent to AI. The proposal will appear here when ready…',
      'agent.restored': 'Returned to the pre-AI state.',
      'agent.actionDone': 'Done — the AI proposal has been applied.',
      'agent.restoreFailed': 'Restore failed. Please try again.',
      'proposal.title': 'AI proposals awaiting approval',
      'proposal.count': '{n}',
      'proposal.close': 'Close',
      'proposal.ignore': 'Ignore',
      'proposal.expand': 'Show {n} files',
      'proposal.collapse': 'Hide files',
      'proposal.commits.title': 'AI smart-save proposal',
      'proposal.commits.split': 'Suggest {n} commits',
      'proposal.commits.single': 'Suggest 1 commit',
      'proposal.commits.group': 'Commit {n}',
      'proposal.commits.messagePh': 'Commit message',
      'proposal.commits.files': '{n} files',
      'proposal.commits.one': 'Commit this group',
      'proposal.commits.one.git': 'commit this group',
      'proposal.commits.exclude': 'Suggested exclusions',
      'proposal.commits.excludeHint': 'Check the files in the selected groups. Ignore rules apply only to untracked files.',
      'proposal.commits.gitignore': 'Append to .gitignore',
      'proposal.commits.gitignoreDone': 'Written to .gitignore',
      'proposal.commits.apply': 'Commit selected {n} in order',
      'proposal.commits.apply.git': 'git add + commit in order',
      'proposal.commits.none': 'Select at least one commit.',
      'proposal.commits.done': 'Committed {n}.',
      'proposal.commits.partial': '{n} group(s) left in this proposal.',
      'proposal.conflict.title': 'AI conflict resolution',
      'proposal.conflict.path': 'File: {path}',
      'proposal.conflict.count': 'AI suggested {n} conflict block(s)',
      'proposal.conflict.view': 'Inspect block by block',
      'proposal.conflict.view.git': 'Open conflicted file',
      'proposal.conflict.apply': 'Accept all AI decisions',
      'proposal.conflict.apply.git': 'Write all decisions',
      'proposal.action.title': 'AI proposed action',
      'proposal.action.reason': 'AI reason: {text}',
      'proposal.action.danger': 'High-risk action. Confirm before running.',
      'proposal.action.needInput': 'Add details and confirm',
      'proposal.action.needInput.git': 'Complete the parameters',
      'proposal.action.apply': 'Approve and run',
      'proposal.action.apply.git': 'Run the plan',
      'proposal.action.ignore': 'Ignore',
      'proposal.action.cmd': 'Will run',
      'diff.aiSuggest': 'Let AI suggest resolutions',
      'diff.aiSuggest.git': 'AI conflict options',
      'diff.aiRecommend': 'AI pick: {choice}',
      'diff.aiReason': 'Why: {text}',
      'diff.aiCustom': 'AI merged code',
      'diff.aiAccept': 'Accept this block',
      'diff.aiAcceptAll': 'Accept all AI decisions',
      'diff.choice.ours': 'Keep mine',
      'diff.choice.theirs': 'Keep theirs',
      'diff.choice.both': 'Keep both',
      'diff.choice.base': 'Keep base',
      'diff.choice.custom': 'Merged code',
      'save.aiExplain': 'Let AI explain this save',
      'save.aiExplain.git': 'AI explain commit',
      'action.aiMessage': 'Let AI read the diff',
      'action.aiMessageHint': 'Ask AI for a commit message from the current changes',
      'banner.proposals': '{n} AI proposal(s) awaiting approval',
      'banner.proposalsShort': 'AI {n}',
    })

    Object.assign(DICTS.zh, {
      'agent.noSession': '当前尚未绑定有效对话（新对话请先发送任意一条消息，或在对话右侧边栏打开），仍可手动存档。',
      'busy.save': '正在存档…',
      'busy.sync': '正在同步远程…',
      'busy.plan': '正在准备操作预览…',
      'busy.execute': '正在执行 Git 操作…',
      'busy.conflict': '正在写入冲突处理结果…',
      'busy.restore': '正在恢复文件…',
      'busy.tag': '正在创建标签…',
      'busy.repo': '正在打开仓库…',
      'busy.ai': '正在发送 AI 请求…',
      'busy.update': '正在保存更改…',
      'busy.read': '正在读取数据…',
      'snapshot.failed': '无法读取仓库。将自动重试。',
      'snapshot.stale': '刷新失败，当前数据可能已过期。将自动重试。',
      'snapshot.invalid': '没有收到有效的仓库状态。',
      'snapshot.timeout': '等待仓库响应超时。',
      'snapshot.gitUnavailable': '无法启动 Git，请检查安装和 PATH 设置。',
      'snapshot.indexError': '暂存区索引无法读取。',
      'snapshot.updating': '正在更新差异…',
      'rollback.risk': '将用目标版本覆盖工作区，并清理读档前列出的多余文件。未跟踪的忽略文件会保留。',
      'rollback.safety': '已有存档会保留。若有未存档改动，将先创建恢复点。可在保险箱中找回。',
      'rollback.index': '独立索引',
      'rollback.cleanup': '仅清理读档前已列出且目标版本中不存在的文件',
      'rollback.check': '正在核对读档范围…',
      'rollback.backup': '正在创建安全恢复点…',
      'rollback.checkout': '正在写回目标版本…',
      'rollback.prune': '正在清理多余文件（{done}/{total}）…',
      'rollback.writeback': '写回前移走的原件保留在 {dir}。旧写入可能仍在那里继续。停止编辑后按 manifest.json 的路径和编号查找，分别复制到仓库外。',
      'rollback.retained': '清理移走的文件保留在 {dir}。如果编辑器仍在写入，请停止编辑，按 manifest.json 的路径和编号核对原件，再复制到仓库外。',
      'rollback.commit': '正在保存读档结果…',
      'rollback.refresh': '正在刷新仓库状态…',
      'busy.saved': '已存档',
      'busy.wait': '{operation} 请稍候，无需再次点击。',
      'busy.previewFailed': '未能生成预览，可以重试。',
      'busy.retryPreview': '重试预览',
      'busy.check': '刷新查看结果',
      'busy.checked': '已刷新仓库状态。',
      'busy.unknown': '执行结果待确认',
      'busy.saveFailed': '存档失败',
      'busy.close': '关闭提示',
      'busy.network': '没有收到操作结果，请刷新查看当前状态。',
      'agent.noTool': '当前宿主未启用 git_save_point 工具，仍可手动存档。',
      'agent.noReceipt': 'dsh 没有确认接收这次请求。',
      'agent.scopeChanged': '已切换仓库，请在当前仓库重新发起。',
      'agent.chatSent': '请求已送达，分析结果会显示在当前对话。',
      'agent.deliveryFailed': '发送失败：{reason}',
      'agent.savedGroups': '已存档 {n} 组',
      'agent.saveBranches': '审阅分支 {target} · 当前分支 {current}',
      'agent.unknownBranch': '游离或无法确认',
      'agent.groupStopped': '本组未提交。请核对分支和文件，处理报错后只重试剩余组。',
      'agent.groupUnsynced': '本组已提交，暂存区未同步。请先核对分支和暂存内容，不要重复提交已完成的组。',
      'agent.skippedGroups': '{n} 组文件已无改动',
      'agent.verifyResult': '未收到提交回执。请查看存档历史确认结果。{reason}',
      'agent.proposalClosed': '当前没有待审阅的 AI 方案。',
    })
    Object.assign(DICTS.en, {
      'agent.noSession': 'No active conversation yet (send a message first in a new chat, or open in the conversation side pane). You can still save manually.',
      'busy.save': 'Saving…',
      'busy.sync': 'Syncing with remote…',
      'busy.plan': 'Preparing preview…',
      'busy.execute': 'Running Git operation…',
      'busy.conflict': 'Applying conflict resolution…',
      'busy.restore': 'Restoring files…',
      'busy.tag': 'Creating tag…',
      'busy.repo': 'Opening repository…',
      'busy.ai': 'Sending AI request…',
      'busy.update': 'Saving changes…',
      'busy.read': 'Loading data…',
      'snapshot.failed': 'Could not read the repository. Retrying automatically.',
      'snapshot.stale': 'Refresh failed. Current data may be out of date. Retrying automatically.',
      'snapshot.invalid': 'No valid repository status was received.',
      'snapshot.timeout': 'The repository took too long to respond.',
      'snapshot.gitUnavailable': 'Could not start Git. Check the installation and PATH.',
      'snapshot.indexError': 'Git could not read the staging index.',
      'snapshot.updating': 'Refreshing changes…',
      'rollback.risk': 'This replaces working files with the selected version and removes extra files identified beforehand. Ignored untracked files are kept.',
      'rollback.safety': 'Existing saves are kept. Unsaved changes are backed up to a recovery point in the Vault first.',
      'rollback.index': 'temporary index',
      'rollback.cleanup': 'Remove only previously listed files absent from the selected version',
      'rollback.check': 'Checking which files to restore…',
      'rollback.backup': 'Creating a recovery point…',
      'rollback.checkout': 'Restoring the selected version…',
      'rollback.prune': 'Cleaning up extra files ({done}/{total})…',
      'rollback.writeback': 'Replaced files are kept in {dir}. An open editor may still write there. Stop editing, match paths to numbered files in manifest.json and copy each version outside the repository.',
      'rollback.retained': 'Files moved during cleanup are kept in {dir}. If an editor is still writing, stop editing, match paths to numbered files in manifest.json and copy the files outside the repository.',
      'rollback.commit': 'Saving the restored version…',
      'rollback.refresh': 'Refreshing repository status…',
      'busy.saved': 'Saved',
      'busy.wait': '{operation} Please wait. No further click is needed.',
      'busy.previewFailed': 'Could not load the preview. You can try again.',
      'busy.retryPreview': 'Retry preview',
      'busy.check': 'Refresh to check',
      'busy.checked': 'Repository status refreshed.',
      'busy.unknown': 'Result unconfirmed',
      'busy.saveFailed': 'Save failed',
      'busy.close': 'Dismiss notification',
      'busy.network': 'No result received. Refresh to check the current state.',
      'agent.noTool': 'The git_save_point tool is unavailable. You can still save manually.',
      'agent.noReceipt': 'dsh did not acknowledge this request.',
      'agent.scopeChanged': 'The repository changed. Start again in the current repository.',
      'agent.chatSent': 'Request accepted. The analysis will appear in this conversation.',
      'agent.deliveryFailed': 'Could not send: {reason}',
      'agent.savedGroups': 'Saved {n} groups',
      'agent.saveBranches': 'Reviewed branch {target} · Current branch {current}',
      'agent.unknownBranch': 'detached or unknown',
      'agent.groupStopped': 'This group was not committed. Check the branch and files, resolve the error, then retry only the remaining groups.',
      'agent.groupUnsynced': 'Committed without syncing the index. Check the branch and staged files before retrying only the remaining groups.',
      'agent.skippedGroups': '{n} groups had no changes',
      'agent.verifyResult': 'No commit receipt arrived. Check the save history before retrying. {reason}',
      'agent.proposalClosed': 'There are no AI proposals awaiting review.',
    })

    // ── 提交规范偏好（预设 + 自定义 + 随时切换）─────────────────────────────
    Object.assign(DICTS.zh, {
      'style.title': '提交说明风格',
      'style.hint': '决定「AI 智能存档」和「AI 生成说明」默认使用的格式，可随时切换',
      'style.current': '当前风格：{name}',
      'style.switch': '切换风格',
      'style.done': '收起',
      'style.saved': '已切换并保存',
      'style.saving': '保存中…',
      'style.failed': '保存失败，请重试',
      'style.example': '示例：{ex}',
      'style.opt.zh-summary': '中文摘要',
      'style.opt.conventional-en': 'Conventional (英文)',
      'style.opt.conventional-zh': 'Conventional (中文)',
      'style.opt.gitmoji': 'Emoji 前缀',
      'style.opt.custom': '自定义',
      'style.ex.zh-summary': '修复登录状态校验',
      'style.ex.conventional-en': 'feat: add export button',
      'style.ex.conventional-zh': 'feat: 新增导出按钮',
      'style.ex.gitmoji': '✨ 新增导出按钮',
      'style.ex.custom': '填写固定前缀或格式要求',
      'style.customPh': '输入固定前缀（如 [前端]）或完整规范（如：以【模块】开头，不超过40字）',
      'style.customSave': '保存规范',
      'style.customEmpty': '请先输入自定义前缀或规范说明',
      'style.tpl1': '[模块] ',
      'style.tpl2': '【前端】',
      'style.tpl3': '以动词开头，用英文简述改动，不超过50字',
      'style.reapply': '按当前风格重写',
      'style.reapplySent': '已请 AI 按「{name}」重新生成提交说明…',
      'style.reapplyPrompt': '请严格按照当前设置的提交说明风格，保留原有分组和文件清单，只重新改写各组的提交说明（message）。',
    })
    Object.assign(DICTS.en, {
      'style.title': 'Commit message style',
      'style.hint': 'Controls the default format for AI smart save and AI message suggestions — switch anytime',
      'style.current': 'Style: {name}',
      'style.switch': 'Switch style',
      'style.done': 'Collapse',
      'style.saved': 'Saved',
      'style.saving': 'Saving…',
      'style.failed': 'Save failed — try again',
      'style.example': 'Example: {ex}',
      'style.opt.zh-summary': 'Chinese summary',
      'style.opt.conventional-en': 'Conventional (EN)',
      'style.opt.conventional-zh': 'Conventional (ZH)',
      'style.opt.gitmoji': 'Emoji prefix',
      'style.opt.custom': 'Custom',
      'style.ex.zh-summary': 'Fix login token check (in Chinese)',
      'style.ex.conventional-en': 'feat: add export button',
      'style.ex.conventional-zh': 'feat: 新增导出按钮',
      'style.ex.gitmoji': '✨ Add export button',
      'style.ex.custom': 'Enter a prefix or formatting rule',
      'style.customPh': 'Enter a prefix (e.g. [UI]) or rule (e.g. imperative English, max 50 chars)',
      'style.customSave': 'Save rule',
      'style.customEmpty': 'Please enter a custom prefix or rule first',
      'style.tpl1': '[Module] ',
      'style.tpl2': 'JIRA-123: ',
      'style.tpl3': 'Start with a verb, imperative English, max 50 chars',
      'style.reapply': 'Rewrite in this style',
      'style.reapplySent': 'Asked AI to rewrite using “{name}”…',
      'style.reapplyPrompt': 'Keep the exact commit groups and file paths, and rewrite each group commit message to strictly match the current commit message style.',
    })

    // ── per-session snapshot store ───────────────────────────────────────────
    // Each chat session keeps its own snapshot/poll state, so concurrent
    // panels (or a session switch mid-poll) can never overwrite each other.
    const stores = new Map() // sessionId -> { snap, version, config, inflight, watching, listeners }
    const pollTimer = { id: 0 }

    function storeFor(sessionId) {
      const key = sessionId || ''
      let st = stores.get(key)
      if (!st) {
        st = {
          sessionId: key,
          snap: null,
          snapshotError: null,
          revision: 0,
          viewReads: 0,
          selection: 0,
          version: 0,
          epoch: 0,
          config: null,
          proposals: [],
          cwd: null,
          aiAvailable: false,
          pending: new Map(),
          notice: null,
          saveTask: null,
          lastSaveRequest: null,
          openHome: null,
          latestCommit: null,
          latestAgentRecovery: null,
          agentProtection: null,
          inflight: null,
          watching: false,
          tick: 0,
          listeners: new Set(),
        }
        stores.set(key, st)
      }
      return st
    }

    function notify(st) {
      st.tick += 1
      for (const fn of st.listeners) {
        try { fn(st.tick) } catch { /* listener errors must not break polling */ }
      }
    }

    async function api(sessionId, action, payload = {}, signal) {
      if (typeof callApi === 'function') {
        return callApi(sessionId || 'default', action, payload, signal)
      }
      const res = await fetch(API_PATH, {
        method: 'POST',
        signal,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, sessionId: sessionId || '', ...payload }),
      })
      if (!res.ok) {
        return { ok: false, message: 'HTTP ' + res.status, error: { code: 'http/' + res.status, message: 'HTTP ' + res.status } }
      }
      return res.json()
    }

    // 只为只读请求设上限。宿主即使忽略 AbortSignal，也能结束等待。
    function readApi(sessionId, action, payload) {
      const controller = new AbortController()
      let timer
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => {
          resolve({ ok: false, error: { code: 'timeout' } })
          controller.abort()
        }, 30000)
        timer.unref?.()
      })
      return Promise.race([api(sessionId, action, payload, controller.signal), timeout])
        .catch(requestFailure).finally(() => clearTimeout(timer))
    }

    function makeApi(sessionId) {
      const st = storeFor(sessionId)
      const call = (action, payload = {}) => {
        if (['fileDiff', 'expandDir', 'graph', 'stashList'].includes(action)) {
          st.viewReads++
          return readApi(sessionId, action, payload).finally(() => { st.viewReads-- })
        }
        const label = action === 'execute' ? executionLabel(payload.actionKey) : requestLabels[action]
        if (!label) return api(sessionId, action, payload).catch(requestFailure)
        if (action === 'selectRepo' || action === 'initRepo') {
          const selection = ++st.selection
          st.inflight = null
          return trackRequest(st, action, { ...payload, selection }, label, async () => {
            const out = await api(sessionId, action, payload).catch(requestFailure)
            if (selection !== st.selection) return { superseded: true }
            if (out?.ok && (!out.snapshot || out.snapshot.error)) {
              // 宿主可能已经切换目录。新仓库读取失败时不可保留旧仓库的操作入口。
              st.inflight = null
              return snapshotFailure(st, out)
            }
            return out
          })
        }
        const target = action === 'applyActionProposal' ? st.proposals.find(p => p.id === payload.id)?.actionKey
          : action === 'execute' ? payload.actionKey : null
        if (target === 'rollback' || target === 'rollbackSave') {
          return trackRequest(st, action, payload, 'rollback.check', entry => loadWithProgress(st, action, payload, entry))
        }
        return trackRequest(st, action, payload, label, () => api(sessionId, action, payload))
      }
      // 诊断 / AI 教程按钮需要沿同一个 api 句柄找回当前会话，避免再传一串 props。
      call.gspSessionId = sessionId || ''
      return call
    }

    // Background snapshots, directory polling and graph reloads stay outside the
    // click feedback. Only identical requests in the same session and repo share work.
    const requestLabels = {
      applyCommitProposal: 'busy.save', applyConflictProposal: 'busy.conflict',
      resolveConflict: 'busy.conflict', resolveAllConflicts: 'busy.conflict', retryConflictStage: 'busy.conflict',
      restoreRecovery: 'busy.restore', restoreFile: 'busy.restore', createTag: 'busy.tag',
      selectRepo: 'busy.repo', initRepo: 'busy.repo', config: 'busy.update',
      dismissProposal: 'busy.update', appendGitignore: 'busy.update', applyActionProposal: 'busy.execute',
      preSaveCheck: 'busy.save', ignoreSaveWarnings: 'busy.update',
      compareCommits: 'busy.read', suggestMessage: 'busy.read', recoveryDetail: 'busy.read',
      stashDetail: 'busy.read', nlIntent: 'busy.plan', diagnose: 'busy.ai',
    }

    function executionLabel(action) {
      if (action === 'save') return 'busy.save'
      if (['push', 'pull', 'sync'].includes(action)) return 'busy.sync'
      return 'busy.execute'
    }

    async function loadWithProgress(st, action, payload, entry) {
      const progressId = Date.now() + '-' + st.tick
      let finished = false
      let timer
      async function update() {
        const out = await api(st.sessionId, 'rollbackProgress', { progressId }).catch(requestFailure)
        if (finished || entry.root !== st.snap?.root) return
        if (out?.progress) {
          entry.label = 'rollback.' + out.progress.phase
          entry.counts = out.progress
          notify(st)
        }
        timer = setTimeout(update, 350)
      }
      timer = setTimeout(update, 350)
      try {
        return await api(st.sessionId, action, { ...payload, progressId })
      } finally {
        finished = true
        clearTimeout(timer)
      }
    }

    function activeRequests(st) {
      return [...st.pending.values()].filter(entry => entry.root === (st.snap?.root || ''))
    }

    function requestFailure(err) {
      const message = String(err?.message || err)
      return { ok: false, message, error: { code: 'network', message } }
    }

    function missingReceipt(out) {
      const code = out?.error?.code || ''
      return code === 'network' || /^http\/5\d\d$/.test(code)
    }

    function trackRequest(st, action, payload, label, work) {
      const root = st.snap?.root || ''
      const key = JSON.stringify([root, action, payload])
      const existing = st.pending.get(key)
      if (existing) return existing.promise
      const entry = { root, label, action, actionKey: payload.actionKey }
      st.notice = null
      entry.promise = Promise.resolve().then(() => work(entry)).catch(requestFailure).then(out => {
        if ((st.snap?.root || '') !== root) return out
        if (action === 'refresh' && !out?.ok) return out // 快照错误有独立的重试入口
        // 冲突面板单独报告写盘和暂存的结果，避免再显示笼统的失败提示。
        const targetError = ['stash-incomplete', 'stash-unknown', 'stash-replayed'].includes(out?.result?.code) ||
          out?.error === 'stale-stash' || ['stale-stash', 'stash-busy'].includes(out?.result?.code) ||
          (out?.error === 'stale-plan' && payload.previewId)
        if ((out?.ok === false || out?.result?.ok === false) && !targetError && !out.needInput && out.error !== 'save-risk' && (label !== 'busy.conflict' || missingReceipt(out))) {
          const message = out.message || out.failed?.error || out.result?.error || out.error?.message || out.error
          st.notice = { root, failed: true, uncertain: missingReceipt(out), action, label, saveError: saveErrorKey(out),
            preview: action === 'prepareAction' ? payload : null, text: typeof message === 'string' ? message : '' }
        } else if ((action === 'execute' && payload.actionKey === 'save' && out?.result?.ok) || (action === 'refresh' && out?.ok)) {
          const notice = { root, key: action === 'refresh' ? 'busy.checked' : 'busy.saved', label }
          st.notice = notice
          setTimeout(() => {
            if (st.notice === notice) { st.notice = null; notify(st) }
          }, 3500)
        }
        return out
      }).finally(() => {
        st.pending.delete(key)
        notify(st)
      })
      st.pending.set(key, entry)
      notify(st)
      return entry.promise
    }

    function applySnapshot(sessionId, snap, version, config, proposals, latestAgentRecovery) {
      if (!snap) return
      const st = storeFor(sessionId)
      st.epoch++
      st.inflight = null
      if (snap.error) {
        st.snapshotError = readFailure(snap)
        notify(st)
        return
      }
      st.snapshotError = null
      if (st.snap?.root !== snap.root || st.snap?.head?.hash !== snap.head?.hash || st.snap?.branch !== snap.branch) {
        st.agentProtection = null
        latestAgentRecovery = null
      }
      if (st.snap?.root !== snap.root) {
        st.saveTask = null
        st.lastSaveRequest = null
        st.cwd = null
        st.latestCommit = null
        st.aiAvailable = false
      }
      st.snap = snap
      st.revision++
      if (version != null) st.version = version
      if (config) st.config = config
      st.proposals = Array.isArray(proposals) ? proposals : []
      st.latestAgentRecovery = latestAgentRecovery || null
      notify(st)
    }

    function readFailure(out) {
      const text = out?.plain || out?.error?.message || out?.message || out?.error
      return { message: typeof text === 'string' ? text : '', code: out?.error?.code || out?.kind }
    }

    function readErrorText(t, failure) {
      if (failure.code === 'timeout') return fmt(t, 'snapshot.timeout')
      if (failure.code === 'spawn-failed') return fmt(t, 'snapshot.gitUnavailable')
      if (/index file (?:smaller|corrupt)|index signature/i.test(failure.message)) {
        return fmt(t, 'snapshot.indexError') + ' ' + failure.message
      }
      return failure.message || fmt(t, 'snapshot.invalid')
    }

    function snapshotFailure(st, out) {
      if (out?.cwd && out.cwd !== (st.cwd || st.snap?.root)) {
        st.epoch++
        st.revision++
        st.snap = null
        st.cwd = out.cwd
        st.version = 0
        st.proposals = []
        st.saveTask = st.lastSaveRequest = st.latestAgentRecovery = st.agentProtection = null
      }
      st.snapshotError = readFailure(out?.snapshot?.error ? out.snapshot : out)
      notify(st)
      return { ok: false, error: st.snapshotError }
    }

    function refreshSnapshot(sessionId, reason = 'poll') {
      const st = storeFor(sessionId)
      // 轮询与挂载可以复用请求。写入或变更通知必须读取事件发生后的状态。
      if (st.inflight && (reason === 'poll' || reason === 'mount')) return st.inflight
      const request = readApi(sessionId, 'snapshot').then(out => {
        if (stores.get(st.sessionId) !== st || st.inflight !== request) return { superseded: true }
        if (!out?.ok || out.snapshot?.error || (!out.snapshot?.root && typeof out.snapshot?.repo !== 'boolean')) {
          return snapshotFailure(st, out)
        }
        st.snapshotError = null
        if (st.snap?.root !== out.snapshot.root || (st.cwd && st.cwd !== out.cwd)) {
          st.saveTask = null
          st.lastSaveRequest = null
          st.epoch++
        }
        st.snap = out.snapshot
        st.revision++
        st.cwd = out.cwd
        st.aiAvailable = out.aiAvailable === true
        st.latestCommit = out.latestCommit || null
        if (out.version != null) st.version = out.version
        if (out.config) st.config = out.config
        st.proposals = Array.isArray(out.proposals) ? out.proposals : []
        if (st.saveTask?.requestId && st.proposals.some(p => p.kind === 'commits' && p.requestId === st.saveTask.requestId)) {
          st.lastSaveRequest = st.saveTask.requestId
          st.saveTask = null
        }
        st.latestAgentRecovery = out.latestAgentRecovery || null
        st.agentProtection = out.agentProtection || null
        notify(st)
        return out
      }).finally(() => {
        if (st.inflight === request) st.inflight = null
      })
      st.inflight = request
      return request
    }

    function hasActiveListeners() {
      for (const st of stores.values()) if (st.listeners.size > 0) return true
      return false
    }

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

    // AGY MCP App: 使用轻量版本号轮询替代长轮询，避免占满 24 并发槽位或关面板报错。
    async function watchLoop(sessionId) {
      const key = sessionId || ''
      const st = stores.get(key)
      if (!st || st.watching) return
      st.watching = true
      try {
        let misses = 0
        let lastProposalCount = (st.proposals && st.proposals.length) || 0
        while (stores.get(key) === st && st.listeners.size > 0) {
          await sleep(misses > 2 ? 12000 : 3500)
          if (stores.get(key) !== st || st.listeners.size === 0) break
          if (typeof document !== 'undefined' && document.hidden) continue
          const epochAtStart = st.epoch || 0
          let out = null
          try {
            out = await api(key, 'versionCheck', {})
          } catch {
            out = null
          }
          if (!out || out.ok === false) {
            misses += 1
            continue
          }
          misses = 0
          if ((st.epoch || 0) !== epochAtStart) continue
          const prevVersion = st.version || 0
          const nextVersion = out.version != null ? out.version : prevVersion
          const nextProposalCount = Number(out.proposalCount || 0)
          if (out.config) st.config = out.config
          if (nextVersion !== prevVersion || nextProposalCount !== lastProposalCount) {
            st.version = nextVersion
            lastProposalCount = nextProposalCount
            await refreshSnapshot(key, 'push')
          }
        }
      } finally {
        st.watching = false
      }
    }

    function ensurePolling() {
      if (pollTimer.id) return
      pollTimer.id = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return
        for (const st of stores.values()) {
          // 大仓库的视图可能需要超过一个轮询周期。避免定时快照反复抢先让响应失效。
          if (st.listeners.size > 0 && (!st.viewReads || st.snapshotError)) refreshSnapshot(st.sessionId, 'poll')
        }
      }, 8000)
    }

    function stopPollingIfIdle() {
      if (hasActiveListeners()) return
      if (pollTimer.id) {
        clearInterval(pollTimer.id)
        pollTimer.id = 0
      }
    }

    function useSavePointStore(sessionId) {
      const [, force] = useState(0)
      const st = storeFor(sessionId)
      useEffect(() => {
        const cur = storeFor(sessionId)
        const fn = () => force(t => t + 1)
        cur.listeners.add(fn)
        ensurePolling()
        watchLoop(sessionId)
        if (!cur.snap) refreshSnapshot(sessionId, 'mount')
        return () => {
          cur.listeners.delete(fn)
          stopPollingIfIdle()
        }
      }, [sessionId])
      return st
    }

    // ── small helpers ────────────────────────────────────────────────────────
    function fmt(t, key, vars) {
      let s
      try { s = t(key) } catch { s = undefined }
      if (typeof s !== 'string') s = key
      if (vars) {
        for (const [k, v] of Object.entries(vars)) s = s.split('{' + k + '}').join(String(v))
      }
      return s
    }

    /**
     * 双模式术语：gitMode 时优先取 "<key>.git"，缺失则回落 plain 文案，
     * 这样切换模式时按钮/标签/面板名全部同步变化，且永不显示裸 key。
     */
    function tl(t, gitMode, key, vars) {
      if (gitMode) {
        const gk = key + '.git'
        let g
        try { g = t(gk) } catch { g = undefined }
        if (typeof g === 'string' && g !== gk && g !== '') return fmt(t, gk, vars)
      }
      return fmt(t, key, vars)
    }

    // 只接受绑定到候选树的完整安检回执。缺少字段时不能当作安全。
    function checkedSave(out) {
      return out?.ok === true && !!out.token && Array.isArray(out.warnings)
        && out.safe === (out.warnings.length === 0)
    }

    function saveErrorKey(out) {
      const result = out?.result || out
      if (result?.committed) return 'safety.committed'
      if (result?.needsConfig?.fields?.includes('user.name')) return 'error.identityTitle'
      if (out?.error === 'scope-changed' || result?.code === 'scope-changed') return 'safety.changed'
      if (out?.error === 'stale-proposal' && !out?.path) return 'safety.proposalChanged'
      return ''
    }

    function committedWarning(t, receipt) {
      return h('div', { role: 'alert', className: 'gsp-safety-err' },
        fmt(t, 'safety.committed'), ' ', receipt.branch, ' ', receipt.hash, savePaths(receipt.paths))
    }

    async function checkQuickSave(api2, expectedToken, t) {
      const out = await api2('preSaveCheck', { expectedToken: expectedToken || '' })
      if (expectedToken && checkedSave(out)) return out
      if (saveErrorKey(out)) return { ok: false, message: fmt(t, saveErrorKey(out)) }
      return { ok: false, message: [fmt(t, 'safety.unavailable'), out?.plain || out?.message || out?.error?.message].filter(Boolean).join(' ') }
    }

    function savePaths(paths) {
      return paths?.length ? h('div', { className: 'gsp-safety-list' },
        paths.map(path => h('code', { key: path, style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, path))) : null
    }

    function shortDate(iso) {
      if (!iso) return ''
      const d = new Date(iso)
      if (Number.isNaN(d.getTime())) return iso
      const now = new Date()
      const sameDay = d.toDateString() === now.toDateString()
      if (sameDay) {
        const mins = Math.max(1, Math.round((now.getTime() - d.getTime()) / 60000))
        if (mins < 60) return mins + 'm'
        return Math.round(mins / 60) + 'h'
      }
      const y = d.getFullYear() === now.getFullYear() ? '' : '/' + String(d.getFullYear()).slice(2)
      return (d.getMonth() + 1) + '/' + d.getDate() + y
    }

    const STATUS_ORDER = { conflict: 0, untracked: 1, modified: 2, added: 3, deleted: 4, renamed: 5, changed: 6, clean: 9, ignored: 10 }
    // 状态点/徽标保留固定色值（图形语义），文字与背景走主题变量。
    const STATE_COLOR = {
      modified: 'var(--gsp-warn)', added: 'var(--gsp-add)', deleted: 'var(--gsp-del)',
      untracked: 'var(--gsp-accent)', renamed: 'var(--gsp-teal)', conflict: 'var(--gsp-danger)',
      ignored: 'var(--gsp-text2)', changed: 'var(--gsp-warn)', clean: 'var(--gsp-text2)',
    }

    /** 把 expandDir 返回的平铺文件列表组装为子树（目录在前，stats 一并保留）。*/
    function buildSubTree(files, basePath) {
      const cleanBase = (basePath || '').replace(/\/+$/, '')
      const rootChildren = []
      const dirIndex = new Map()
      const ensureDir = (p) => {
        if (!p) return null
        let node = dirIndex.get(p)
        if (node) return node
        const segs = p.split('/')
        let parentChildren = rootChildren
        let acc = ''
        let parentNode = null
        for (const seg of segs) {
          acc = acc ? acc + '/' + seg : seg
          const full = cleanBase ? cleanBase + '/' + acc : acc
          node = dirIndex.get(full)
          if (!node) {
            node = {
              type: 'dir', dir: true, name: seg, path: full, state: null,
              staged: false, unstaged: false, untracked: false, ignored: false,
              collapsed: false, fileCount: 0, children: [], stats: { adds: 0, dels: 0 },
              summary: { changed: 0, files: 0 },
            }
            parentChildren.push(node)
            dirIndex.set(full, node)
          }
          parentNode = node
          parentChildren = node.children
        }
        return parentNode
      }
      for (const f of files || []) {
        if (!f || !f.path) continue
        const rel = cleanBase && f.path.startsWith(cleanBase + '/') ? f.path.slice(cleanBase.length + 1) : f.path
        const segs = rel.split('/')
        const relDir = segs.length > 1 ? segs.slice(0, -1).join('/') : ''
        const fullDir = relDir ? (cleanBase ? cleanBase + '/' + relDir : relDir) : ''
        if (relDir) ensureDir(relDir)
        const parent = fullDir ? dirIndex.get(fullDir) : null
        const node = {
          type: 'file', dir: false, name: segs[segs.length - 1], path: f.path,
          state: f.state || 'clean', staged: !!f.staged, unstaged: !!f.unstaged,
          untracked: !!f.untracked, ignored: !!f.ignored,
          stats: { adds: (f.stats && f.stats.adds) || f.adds || 0, dels: (f.stats && f.stats.dels) || f.dels || 0 },
        }
        if (f.renameFrom) node.renameFrom = f.renameFrom
        ;(parent ? parent.children : rootChildren).push(node)
        // bubble change counts + stats
        let p = fullDir
        while (p) {
          const d = dirIndex.get(p)
          if (d) {
            if (!node.ignored) d.summary.changed += 1
            d.stats.adds += node.stats.adds
            d.stats.dels += node.stats.dels
          }
          p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
        }
      }
      const sortRec = (children) => {
        children.sort((a, b) => {
          if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
          return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
        })
        for (const c of children) if (c.children) sortRec(c.children)
      }
      sortRec(rootChildren)
      return rootChildren
    }

    /** 只保留有变更（或被忽略）的节点副本；stats 跟着一起带过去。*/
    function pruneChanged(node) {
      if (node.type === 'file') {
        if (node.ignored) return null
        if (node.state && node.state !== 'clean') return node
        return null
      }
      const out = { ...node, children: [] }
      const kids = node.children || []
      for (const c of kids) {
        const kept = pruneChanged(c)
        if (kept) out.children.push(kept)
      }
      if (out.children.length === 0 && !(node.state && node.state !== 'clean' && node.state !== 'ignored')) return null
      return out
    }

    /**
     * 未跟踪文件的"全新增行"视图：把 readNewFile 的纯文本包装成 pseudo hunk，
     * 让新人看到的就是一张全部为绿色的新增 diff，而不是"没有可显示的差异"。
     */
    function normalizeNewFileDiff(diff) {
      if (!diff || diff.mode !== 'new' || diff.binary) return diff
      if (typeof diff.text !== 'string' || diff.text === '') return diff
      const lines = diff.text.split('\n')
      if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
      return {
        ...diff,
        hunks: [{
          header: '',
          oldStart: 0,
          newStart: 1,
          lines: lines.map(l => '+' + l),
        }],
        lineCount: lines.length,
      }
    }

    // 冲突标记行：兼容 unified / combined diff 的行首前缀（+ / - / 空格 / ++ / -- 等）
    const CONFLICT_LINE_RE = /^[+\- ]*(?:<{7}|={7}|>{7}|\|{7})/
    function isConflictLine(line) {
      return CONFLICT_LINE_RE.test(String(line || ''))
    }

    // ── styles (single <style> element, .gsp-* scoped) ───────────────────────
    const GSP_CSS = `
:is(.gsp-root,.gsp-banner){
  --gsp-bg:var(--dsw-alias-bg-base,Canvas);
  --gsp-text:var(--dsw-alias-label-primary,CanvasText);
  --gsp-surface:color-mix(in srgb, var(--gsp-text) 5%, var(--gsp-bg));
  --gsp-elevated:color-mix(in srgb, var(--gsp-text) 10%, var(--gsp-bg));
  --gsp-border:color-mix(in srgb, var(--gsp-text) 8%, transparent);
  --gsp-border2:color-mix(in srgb, var(--gsp-text) 18%, transparent);
  --gsp-text2:color-mix(in srgb, var(--dsw-alias-label-secondary,var(--gsp-text)) 78%, var(--gsp-text));
  --gsp-text3:color-mix(in srgb, var(--gsp-text) 70%, var(--gsp-bg));
  --gsp-accent:color-mix(in srgb, var(--dsw-alias-link,var(--dsw-alias-brand-primary,var(--gsp-text))) 72%, var(--gsp-text));
  --gsp-success:color-mix(in srgb, var(--dsw-alias-state-success-primary,var(--gsp-text)) 68%, var(--gsp-text));
  --gsp-warn:color-mix(in srgb, var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,var(--gsp-text))) 62%, var(--gsp-text));
  --gsp-danger:color-mix(in srgb, var(--dsw-alias-state-error-primary,var(--gsp-text)) 68%, var(--gsp-text));
  --gsp-purple:color-mix(in srgb, var(--dsw-alias-chart-tools,var(--dsw-alias-color-purple-primary,var(--gsp-accent))) 72%, var(--gsp-text));
  --gsp-teal:var(--dsw-alias-color-cyan-primary,color-mix(in srgb, var(--gsp-success) 58%, var(--gsp-accent)));
  --gsp-add:color-mix(in srgb, var(--dsw-alias-file-diff-added-marker,var(--gsp-success)) 68%, var(--gsp-text));
  --gsp-del:color-mix(in srgb, var(--dsw-alias-file-diff-deleted-marker,var(--gsp-danger)) 68%, var(--gsp-text));
  --gsp-add-bg:color-mix(in srgb, var(--gsp-add) 12%, var(--gsp-bg));
  --gsp-del-bg:color-mix(in srgb, var(--gsp-del) 12%, var(--gsp-bg));
  --gsp-space-1:4px;--gsp-space-2:8px;--gsp-space-3:12px;--gsp-space-4:16px;
  --gsp-radius-card:12px;--gsp-radius-control:8px;--gsp-radius-pill:999px;
  --gsp-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
  font:13px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums;color:var(--gsp-text);
}
.gsp-root{width:100%;box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;background:var(--gsp-bg);scrollbar-color:color-mix(in srgb, var(--gsp-text) 24%, transparent) transparent}
.gsp-root *,.gsp-banner *{box-sizing:border-box}
.gsp-root :is(.gsp-pane,.gsp-body,.gsp-tray,.gsp-gbody,.gsp-dir-list){scrollbar-width:thin}
.gsp-root :is(button,input,textarea,select),.gsp-banner button{font-variant-numeric:tabular-nums}
.gsp-root :focus-visible,.gsp-banner :focus-visible{outline:2px solid var(--gsp-accent);outline-offset:-2px}
.gsp-root :is(button,input,textarea,select):disabled,.gsp-banner button:disabled{opacity:.55;cursor:default}
.gsp-icon{display:inline-block;vertical-align:middle;flex:none;pointer-events:none}
.gsp-icon[data-direction="down"]{transform:rotate(90deg)}
.gsp-icon[data-direction="up"]{transform:rotate(-90deg)}
.gsp-icon[data-direction="left"]{transform:rotate(180deg)}
.gsp-icon-sparkles{color:var(--gsp-purple)}
header.gsp-head{position:relative;z-index:3;display:flex;align-items:center;gap:4px;min-width:0;height:40px;flex:none;padding:4px 8px;background:var(--gsp-bg);border-bottom:1px solid var(--gsp-border)}
.gsp-head-sub{font-size:12px;color:var(--gsp-text2);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-mode{display:inline-flex;align-items:center;gap:2px;padding:2px;background:var(--gsp-surface);border-radius:var(--gsp-radius-control);flex:none}
.gsp-mode-btn{padding:4px 8px;font:inherit;font-size:12px;border:0;border-radius:7px;background:transparent;color:var(--gsp-text2);cursor:pointer}
.gsp-mode-btn.gsp-on{background:var(--gsp-bg);box-shadow:0 1px 3px var(--gsp-border);color:var(--gsp-text);font-weight:600}
.gsp-chip{font-size:11px;padding:2px 8px;border-radius:var(--gsp-radius-pill);background:color-mix(in srgb, currentColor 12%, transparent);color:var(--gsp-text2);white-space:nowrap;flex:none}
.gsp-chip.gsp-warn{color:var(--gsp-warn)}
.gsp-chip.gsp-good{color:var(--gsp-success)}
.gsp-chip.gsp-bad{color:var(--gsp-danger)}
.gsp-btn{display:inline-flex;align-items:center;justify-content:center;gap:var(--gsp-space-1);max-width:100%;min-height:32px;padding:4px 12px;font:inherit;font-size:12px;line-height:1.4;border:1px solid var(--gsp-border);border-radius:var(--gsp-radius-control);background:var(--gsp-surface);color:var(--gsp-text);cursor:pointer;flex:none}
.gsp-btn:hover{background:var(--gsp-elevated)}
.gsp-btn:disabled{opacity:.5;cursor:default}
.gsp-nav{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--gsp-border);flex:none}
.gsp-nav-sp{flex:1}
.gsp-viewbtn{padding:4px 8px;font:inherit;font-size:12px;border:0;border-radius:7px;background:transparent;color:var(--gsp-text2);cursor:pointer}
.gsp-viewbtn.gsp-on{background:var(--gsp-elevated);color:var(--gsp-text);font-weight:600}
.gsp-toggleset{display:inline-flex;padding:2px;background:var(--gsp-surface);border-radius:var(--gsp-radius-control);flex:none}
.gsp-body{flex:1;min-height:0;overflow-y:auto;padding:var(--gsp-space-2) var(--gsp-space-3) var(--gsp-space-4)}
.gsp-summary{display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--gsp-surface);border-bottom:1px solid var(--gsp-border);flex:none;flex-wrap:wrap}
.gsp-summary-num{font-size:14px;font-weight:600}
.gsp-summary-sub{color:var(--gsp-text2)}
.gsp-stat{font-size:12px}
.gsp-stat.gsp-add{color:var(--gsp-add)}.gsp-stat.gsp-del{color:var(--gsp-del)}
.gsp-branchbar{display:flex;align-items:center;gap:8px;padding:4px 12px;border-bottom:1px solid var(--gsp-border);flex:none;flex-wrap:wrap}
.gsp-branchbar-label{font-size:12px;color:var(--gsp-text2);flex:none}
.gsp-select{font:inherit;font-size:12px;color:var(--gsp-text);background:var(--gsp-surface);border:1px solid var(--gsp-border2);border-radius:var(--gsp-radius-control);padding:4px 8px;max-width:200px}
.gsp-tree-row{display:flex;align-items:center;gap:var(--gsp-space-2);min-height:32px;padding:4px 8px;border-radius:var(--gsp-radius-control);cursor:default;min-width:0}
.gsp-tree-row.gsp-click{cursor:pointer}
.gsp-tree-row.gsp-click:hover{background:var(--gsp-elevated)}
.gsp-files button.gsp-tree-row,.gsp-files button.gsp-tree-name{border:0;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer}.gsp-files button.gsp-tree-row{width:100%}.gsp-files button.gsp-tree-name{padding:0}.gsp-files button.gsp-dim{color:var(--gsp-text3)}
.gsp-tree-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-tree-name.gsp-dim{color:var(--gsp-text3)}
.gsp-tree-status{display:flex;flex-direction:column;align-items:center;flex:none;white-space:nowrap;font-size:11px;line-height:15px;color:var(--gsp-text2)}
.gsp-rename{overflow-wrap:anywhere;font-family:var(--gsp-mono)}
.gsp-tree-caret{display:inline-flex;align-items:center;justify-content:center;width:16px;flex:none;color:var(--gsp-text3)}
.gsp-badge{display:inline-flex;align-items:center;font-size:11px;line-height:18px;padding:0 8px;border-radius:var(--gsp-radius-pill);color:color-mix(in srgb, var(--gsp-tone,var(--gsp-text2)) 80%, var(--gsp-text));background:color-mix(in srgb, var(--gsp-tone,var(--gsp-text2)) 12%, transparent);flex:none;white-space:nowrap}
.gsp-dots{font-size:11px;color:var(--gsp-text2);flex:none;padding:2px 8px;cursor:pointer;width:100%;text-align:left;border:0;background:transparent}
.gsp-dots:hover{color:var(--gsp-text);text-decoration:underline}
.gsp-empty{padding:24px 12px;text-align:center;color:var(--gsp-text2)}
.gsp-empty h4{margin:0 0 8px;color:var(--gsp-text);font-size:14px}
.gsp-empty p{margin:0 0 12px;color:var(--gsp-text2);font-size:12px}
.gsp-err{padding:8px 4px;color:var(--gsp-danger);font-size:12px;white-space:pre-wrap}
.gsp-loading{padding:24px;text-align:center;color:var(--gsp-text2)}
.gsp-progress{display:flex;align-items:center;gap:8px;padding:8px 12px;flex:none;font-size:13px;color:var(--gsp-text);background:var(--gsp-surface);border-bottom:1px solid var(--gsp-border);overflow-wrap:anywhere}
.gsp-progress>span:not(.gsp-spinner){flex:1}
.gsp-progress button{flex:none}
/* 进度反馈按产品要求始终播放，不跟随系统“减少动态效果”。 */
.gsp-spinner{width:12px;height:12px;flex:none;box-sizing:border-box;border:2px solid var(--gsp-border2);border-top-color:var(--gsp-accent);border-radius:50%;animation:gsp-spin .8s linear infinite}
@keyframes gsp-spin{to{transform:rotate(360deg)}}
.gsp-diff{font-family:var(--gsp-mono);font-size:12px}
.gsp-diff-head{display:flex;align-items:center;gap:8px;padding:8px 2px 8px;flex-wrap:wrap}
.gsp-diff-head .gsp-toggleset{max-width:100%;flex-wrap:wrap;box-sizing:border-box}
.gsp-diff-head .gsp-viewbtn{flex:auto;white-space:normal}
.gsp-refreshing{position:sticky;top:0;z-index:1;height:0;overflow:visible;color:var(--gsp-text2);font-size:12px}
.gsp-refreshing+div{visibility:hidden}
.gsp-snapshot-error{max-height:40%;overflow:auto;align-items:flex-start}
.gsp-diff-path{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--gsp-mono)}
.gsp-hunk-h{color:var(--gsp-accent);background:var(--gsp-surface);padding:1px 8px;border-radius:4px 4px 0 0}
.gsp-dl{display:flex;min-height:18px}
.gsp-dl-no{width:34px;flex:none;text-align:right;padding-right:8px;color:var(--gsp-text3);user-select:none}
.gsp-dl-c{flex:1;min-width:0;white-space:pre-wrap;word-break:break-all;padding-right:8px;color:var(--gsp-text)}
.gsp-dl.gsp-add .gsp-dl-c{background:var(--gsp-add-bg)}
.gsp-dl.gsp-add .gsp-dl-no{color:var(--gsp-add)}
.gsp-dl.gsp-del .gsp-dl-c{background:var(--gsp-del-bg)}
.gsp-dl.gsp-del .gsp-dl-no{color:var(--gsp-del)}
.gsp-dl.gsp-conflict .gsp-dl-c{background:color-mix(in srgb, var(--gsp-warn) 14%, var(--gsp-bg));font-weight:600}
.gsp-dl.gsp-conflict .gsp-dl-no{color:var(--gsp-warn)}
.gsp-conflict-guide{margin:8px 0;padding:8px 12px;border-radius:var(--gsp-radius-card);background:color-mix(in srgb, var(--gsp-warn) 10%, var(--gsp-surface))}
.gsp-note{font-size:12px;color:var(--gsp-text2);padding:4px 2px}
.gsp-hist{padding:0 4px}
.gsp-hist .gsp-err,.gsp-hist .gsp-note,.gsp-runresult .gsp-err,.gsp-runresult .gsp-note{overflow-wrap:anywhere}
.gsp-hist-item{background:var(--gsp-surface);border-radius:var(--gsp-radius-card);margin-bottom:8px;overflow:hidden}
.gsp-hist-row{display:flex;align-items:center;gap:8px;padding:12px 12px;cursor:pointer}
.gsp-hist-row:hover{background:var(--gsp-elevated)}
.gsp-recovery-icon{color:var(--gsp-accent)}
.gsp-hist-subj{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-hist-meta{font-size:11px;color:var(--gsp-text2);flex:none}
.gsp-hist-detail{border-top:1px solid var(--gsp-border);padding:8px 8px}
.gsp-hist-file{display:flex;gap:8px;font-size:12px;padding:1px 0;font-family:var(--gsp-mono)}
.gsp-hist-file .gsp-dots2{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--gsp-text)}
.gsp-init{margin:12px 8px}
.gsp-banner{display:flex;align-items:center;flex-wrap:nowrap;gap:var(--gsp-space-1);width:100%;min-width:0;height:30px;min-height:30px;max-height:30px;box-sizing:border-box;margin:4px 0;padding:0 4px 0 8px;border:0;border-radius:var(--gsp-radius-pill);background:color-mix(in srgb, var(--gsp-surface) 84%, transparent);cursor:pointer;overflow:hidden}
.gsp-banner:hover{background:color-mix(in srgb, var(--gsp-elevated) 88%, transparent)}
.gsp-banner-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--gsp-success);animation:gsp-breathe 2.6s ease-in-out infinite}
.gsp-banner-dot.gsp-bad{background:var(--gsp-danger)}
.gsp-banner-title{flex:1 1 auto;min-width:0;font-size:12px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gsp-banner-acts{display:flex;align-items:center;gap:var(--gsp-space-1);flex:0 0 auto}
.gsp-banner-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;flex:0 0 auto;white-space:nowrap;min-width:24px;height:24px;padding:0 4px;border:0;border-radius:var(--gsp-radius-pill);background:transparent;color:var(--gsp-text2);font:inherit;font-size:11px;cursor:pointer}
.gsp-banner-btn.gsp-primary{color:var(--gsp-accent);background:color-mix(in srgb, var(--gsp-accent) 12%, transparent);font-weight:600}
.gsp-banner-btn:hover:enabled{color:var(--gsp-text);background:var(--gsp-elevated)}
.gsp-banner[data-tier="tiny"] .gsp-banner-btn{padding:0}
.gsp-banner-title .gsp-icon{margin-right:4px}
.gsp-check{flex:none;margin:0 2px 0 0;accent-color:var(--gsp-accent)}
.gsp-actions{display:flex;flex-wrap:wrap;gap:4px;padding:8px 8px;border-bottom:1px solid var(--gsp-border);flex:none}
.gsp-act{font-size:12px;padding:4px 8px}
.gsp-act.gsp-risk{color:var(--gsp-danger);background:color-mix(in srgb, var(--gsp-danger) 12%, var(--gsp-bg));border-color:transparent}
.gsp-act-sep{flex:none;width:1px;background:var(--gsp-border);margin:2px 4px}
.gsp-actioncard{width:100%;border:1px solid var(--gsp-border);border-radius:var(--gsp-radius-card);padding:var(--gsp-space-3);margin-top:4px;background:var(--gsp-surface)}
.gsp-actioncard.gsp-danger{border-inline-start:2px solid var(--gsp-danger)}
.gsp-card-title{font-size:13px;font-weight:600;color:var(--gsp-text);margin-bottom:4px}
.gsp-card-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
.gsp-param{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--gsp-text2);margin:8px 0}
.gsp-msg-row{display:flex;gap:8px;align-items:center}
.gsp-msg-row .gsp-input{flex:1;min-width:0}
.gsp-input{background:var(--gsp-bg);border:1px solid var(--gsp-border2);border-radius:var(--gsp-radius-control);color:var(--gsp-text);padding:8px 12px;font:inherit;font-size:12px;width:100%;min-width:0}
.gsp-input:focus{outline:2px solid color-mix(in srgb, var(--gsp-accent) 26%, transparent);outline-offset:0;border-color:var(--gsp-accent)}
.gsp-opt{display:flex;align-items:flex-start;gap:8px;font-size:12px;color:var(--gsp-text);margin:4px 0;cursor:pointer}
.gsp-opt input{margin-top:2px;accent-color:var(--gsp-accent)}
.gsp-opt-hint{display:block;color:var(--gsp-text2);font-size:11px}
.gsp-term{background:var(--gsp-bg);border:1px solid var(--gsp-border);border-radius:10px;padding:8px;margin:8px 0;font-family:var(--gsp-mono);font-size:11px;max-height:200px;overflow:auto}
.gsp-term-cmd{color:var(--gsp-accent);white-space:pre-wrap;margin:0}
.gsp-term-out{color:var(--gsp-text2);white-space:pre-wrap;margin:2px 0}
.gsp-term-err{color:var(--gsp-danger);white-space:pre-wrap;margin:2px 0}
.gsp-runresult{width:100%;border-radius:var(--gsp-radius-card);padding:var(--gsp-space-3);margin-top:4px;background:var(--gsp-surface)}
.gsp-runresult-head{display:flex;align-items:center;gap:8px}
.gsp-ok{color:var(--gsp-success)}
.gsp-bad{color:var(--gsp-danger)}
.gsp-btn.gsp-go{color:var(--gsp-success);background:color-mix(in srgb, var(--gsp-success) 12%, var(--gsp-bg));border-color:transparent}
.gsp-btn.gsp-go:hover{background:color-mix(in srgb, var(--gsp-success) 18%, var(--gsp-bg))}
.gsp-actioncard .gsp-card-actions{flex-wrap:wrap}
.gsp-actioncard .gsp-go,.gsp-actioncard .gsp-note,.gsp-actioncard .gsp-err,.gsp-stash-target{max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere}
.gsp-actioncard.gsp-danger .gsp-go{color:var(--gsp-danger);background:color-mix(in srgb, var(--gsp-danger) 12%, var(--gsp-bg))}
.gsp-btn.gsp-ghost{color:var(--gsp-text2);background:transparent;border-color:transparent}
.gsp-btn.gsp-ghost:hover:enabled{background:var(--gsp-elevated)}
.gsp-btn.gsp-small{padding:4px 8px;font-size:12px;min-height:28px}
.gsp-sec-h{font-size:13px;color:var(--gsp-text);margin:4px 2px 8px}
.gsp-config{border-radius:var(--gsp-radius-card);padding:8px 12px;margin:8px 0;background:color-mix(in srgb, var(--gsp-warn) 8%, var(--gsp-surface))}
.gsp-config-title{font-size:13px;font-weight:600;color:var(--gsp-text);margin-bottom:4px}
.gsp-stash-item{display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:var(--gsp-radius-card);background:var(--gsp-surface);margin-bottom:8px;flex-wrap:wrap}
.gsp-stash-ref{font-family:var(--gsp-mono);font-size:11px;color:var(--gsp-accent);background:color-mix(in srgb, currentColor 12%, transparent);border-radius:var(--gsp-radius-pill);padding:0 8px;flex:none}
.gsp-stash-subj{flex:1;min-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-stash-meta{font-size:11px;color:var(--gsp-text2);flex:none}
.gsp-stash-intro{display:block;width:240px;max-width:100%;height:auto;margin:-2px auto 12px;overflow:visible}
.gsp-stash-intro .gsp-sa-cap{font-size:9px;fill:var(--gsp-text3);text-anchor:middle}
.gsp-stash-intro .gsp-sa-status{font-size:10px;fill:var(--gsp-text2);text-anchor:middle}
.gsp-stash-intro .gsp-sa-chip{transform-box:fill-box;transform-origin:center;animation:gsp-sa-fly 4.5s ease-in-out infinite}
.gsp-stash-intro .gsp-sa-chip2{animation-delay:.12s}
.gsp-stash-intro .gsp-sa-check{transform-box:fill-box;transform-origin:center;opacity:0;animation:gsp-sa-check 4.5s ease-in-out infinite}
.gsp-stash-intro .gsp-sa-clean{opacity:0;animation:gsp-sa-clean 4.5s ease-in-out infinite}
.gsp-stash-intro .gsp-sa-back{opacity:0;animation:gsp-sa-back 4.5s ease-in-out infinite}
@keyframes gsp-sa-fly{0%,8%{transform:translate(0,0)}24%,56%{transform:translate(var(--sa-tx),var(--sa-ty))}74%,100%{transform:translate(0,0)}}
@keyframes gsp-sa-check{0%,23%{opacity:0;transform:scale(.6)}30%,56%{opacity:1;transform:scale(1)}64%,100%{opacity:0;transform:scale(1)}}
@keyframes gsp-sa-clean{0%,24%{opacity:0}30%,52%{opacity:1}60%,100%{opacity:0}}
@keyframes gsp-sa-back{0%,58%{opacity:0}64%,88%{opacity:1}94%,100%{opacity:0}}
/* 草稿箱演示按产品要求始终播放，不跟随系统“减少动态效果”。 */
.gsp-stash-guide{padding:2px 2px 4px;border-bottom:1px solid var(--gsp-border);margin-bottom:8px}
.gsp-stash-lead{margin:0 auto 2px;max-width:300px;text-align:center;font-size:12px;line-height:1.55;color:var(--gsp-text2)}
.gsp-stash-pick{border-radius:var(--gsp-radius-card);background:var(--gsp-surface);padding:var(--gsp-space-3);text-align:left}
.gsp-stash-sec-title{display:flex;align-items:center;gap:8px;font-size:11px;font-weight:600;color:var(--gsp-text2)}
.gsp-stash-sec-title:before{content:"";width:3px;height:10px;border-radius:2px;background:var(--gsp-accent);flex:none}
.gsp-stash-pick-title{margin:0 0 8px}
.gsp-stash-pick-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px}
.gsp-stash-all{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--gsp-text2);cursor:pointer;flex:none}
.gsp-stash-pick-count{font-size:11px;color:var(--gsp-text3);flex:1;min-width:80px}
.gsp-stash-pick-list{max-height:156px;overflow:auto;border-top:1px solid var(--gsp-border);padding-top:4px}
.gsp-stash-file{display:flex;align-items:center;gap:4px;padding:4px 2px;border-radius:4px;font-size:12px;cursor:pointer}
.gsp-stash-file:hover{background:var(--gsp-elevated)}
.gsp-stash-file-path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--gsp-mono);font-size:11px;color:var(--gsp-text)}
.gsp-stash-file .gsp-badge{font-size:10px;line-height:15px}
.gsp-stash-pick-note{margin:4px 0 0;font-size:11px;line-height:1.4;color:var(--gsp-text3)}
.gsp-stash-pick-empty{margin:0;text-align:center;font-size:12px;color:var(--gsp-text2);padding:8px 0}
.gsp-stash-list-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 2px 8px}
.gsp-stash-list-title:before{background:var(--gsp-teal)}
.gsp-stash-list-count{font-size:11px;color:var(--gsp-text3);flex:none}
.gsp-stash-list-empty{margin:0;padding:12px;border-radius:var(--gsp-radius-card);text-align:center;font-size:12px;color:var(--gsp-text2);background:var(--gsp-surface)}
`

    // ── 阶段 3：冲突卡片 / 诊断 / 指令栏 / 设置行 ─────────────────────────────
    const GSP_P3_CSS = `
.gsp-nl-prev{margin:8px 12px;padding:12px;border-radius:var(--gsp-radius-card);background:var(--gsp-surface);flex:none}
.gsp-conflict-card{margin:8px 0;padding:12px;border-radius:var(--gsp-radius-card);background:color-mix(in srgb, var(--gsp-warn) 8%, var(--gsp-surface))}
.gsp-cblock{border-top:1px dashed var(--gsp-border);padding:6px 0}
.gsp-cblock:first-of-type{border-top:0;padding-top:2px}
.gsp-cblock-head{font-size:12px;color:var(--gsp-text2)}
.gsp-cside{font-size:11.5px;color:var(--gsp-text2);margin-top:6px;overflow-wrap:anywhere}
.gsp-cprev{font-family:var(--gsp-mono);font-size:11.5px;color:var(--gsp-text);background:var(--gsp-bg);white-space:pre-wrap;margin:3px 0;padding:6px;max-height:16em;overflow:auto;overflow-wrap:anywhere}
.gsp-conflict-card .gsp-btn{white-space:normal;height:auto;max-width:100%}
.gsp-cbtns{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.gsp-pill.gsp-src{font-size:11px;padding:0 8px;line-height:16px}
.gsp-pill.gsp-src.gsp-src-agent{color:var(--gsp-accent)}
.gsp-cfg{display:flex;align-items:center;gap:6px;padding:4px 10px;font-size:11.5px;color:var(--gsp-text3);border-bottom:1px solid var(--gsp-border);flex:none;flex-wrap:wrap}
.gsp-cfg label{display:flex;align-items:center;gap:4px;cursor:pointer;color:var(--gsp-text2)}
.gsp-cfg input{accent-color:var(--gsp-accent);width:12px;height:12px}
.gsp-diag{margin-top:6px}
.gsp-diag textarea{width:100%;box-sizing:border-box;min-height:64px;font-family:var(--gsp-mono);font-size:11.5px;padding:6px;border:1px solid var(--gsp-border);border-radius:var(--gsp-radius-control);background:var(--gsp-surface);color:var(--gsp-text2)}
.gsp-guide{margin-top:8px}
.gsp-guide-toggle{padding:0;background:none;border:0;color:var(--gsp-accent);font-size:11.5px;cursor:pointer;text-align:left}
.gsp-guide-body{margin-top:4px;padding:8px;border-radius:10px;background:var(--gsp-surface)}
.gsp-guide-format{margin:4px 0 0;font-family:var(--gsp-mono);font-size:11px;color:var(--gsp-text2);white-space:pre-wrap;word-break:break-all}
.gsp-guide textarea{width:100%;box-sizing:border-box;min-height:54px;margin-top:6px;font:11.5px/1.45 var(--gsp-mono);color:var(--gsp-text2);background:var(--gsp-elevated);border:1px solid var(--gsp-border);border-radius:var(--gsp-radius-control);padding:6px 8px;resize:vertical}
`

    // ── 真正的地铁图版式：左轨道 + 右存档条 ─────────────────────────────────
    const GSP_MAP_CSS = `
.gsp-gsum{padding:0 2px 8px;font-size:11px;color:var(--gsp-text3);flex:none}
.gsp-gtrack{position:relative;width:100%}
.gsp-gsvg{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.gsp-wires path{transition:opacity .15s ease}
.gsp-slot-abs{position:absolute;right:0;display:flex;align-items:center;min-width:0}
.gsp-slot-abs .gsp-save{flex:1;min-width:0}
.gsp-gtrack .gsp-save{align-items:stretch;padding:4px 8px;border:1px solid transparent;border-left-width:2px;border-left-style:solid;border-radius:10px;background:transparent;display:flex;flex-direction:column;justify-content:center;gap:2px;box-sizing:border-box;cursor:pointer}
.gsp-gtrack .gsp-save.gsp-head{background:color-mix(in srgb, var(--gsp-accent) 8%, var(--gsp-bg))}
.gsp-gtrack .gsp-save:hover{background:var(--gsp-surface);border-color:var(--gsp-border)}
.gsp-gtrack .gsp-save.gsp-on{background:var(--gsp-elevated);border-color:var(--gsp-border2)}
.gsp-gtrack .gsp-save.gsp-wip{border-style:dashed}
.gsp-gtrack .gsp-save-top{gap:8px}
.gsp-gtrack .gsp-save-sub{font-size:12.5px;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:1}
.gsp-gtrack .gsp-save-num{font-size:11px;color:var(--gsp-text3);flex:none;font-family:var(--gsp-mono)}
.gsp-gtrack .gsp-save-meta{gap:4px;font-size:11px;color:var(--gsp-text3);flex-wrap:nowrap;overflow:hidden}
.gsp-gtrack .gsp-save-meta .gsp-pill{flex:none}
.gsp-gapchip{margin-right:8px;font-size:11px;color:var(--gsp-text3);border:1px dashed var(--gsp-border2);border-radius:var(--gsp-radius-control);padding:1px 4px;flex:none}
.gsp-pill.gsp-tag::before{content:'';width:5px;height:5px;background:currentColor;transform:rotate(45deg)}
.gsp-pill.gsp-remote::before{content:'';width:5px;height:5px;border-radius:50%;border:1.2px solid currentColor}
.gsp-pill.gsp-merge::before{content:'';width:5px;height:5px;border-radius:50%;border:1.4px solid currentColor;box-shadow:0 0 0 1.5px var(--gsp-bg),0 0 0 2.6px currentColor}
.gsp-pill.gsp-here{color:var(--gsp-accent);font-weight:600}
`

    // ── 仓库目录选择器 ─────────────────────────────────────────────────────────
    const GSP_DIR_CSS = `
.gsp-repopath{display:flex;align-items:center;gap:4px;margin:0 2px 8px;padding:4px 8px;border-radius:var(--gsp-radius-control);background:var(--gsp-surface);border:1px solid var(--gsp-border);font-size:12px;color:var(--gsp-text2);min-width:0}
.gsp-repopath-label{flex:none;color:var(--gsp-text3)}
.gsp-repopath-value{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--gsp-mono);color:var(--gsp-text)}
.gsp-dirpick{border-radius:var(--gsp-radius-card);background:var(--gsp-surface);padding:12px;margin:0 0 8px;box-sizing:border-box;max-width:100%;min-width:0}
.gsp-dirpick-compact{margin:0 0 8px}
.gsp-dir-head{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--gsp-text);margin-bottom:4px}
.gsp-dir-hint{margin:0 0 8px;font-size:11.5px;line-height:1.5;color:var(--gsp-text3)}
.gsp-dir-cur{display:flex;align-items:center;gap:4px;font-size:12px;color:var(--gsp-text3);margin:2px 0 4px;min-width:0}
.gsp-dir-cur-value{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--gsp-mono);color:var(--gsp-text2)}
.gsp-dir-crumb{display:block;font-size:11px;color:var(--gsp-text3);margin-bottom:8px;word-break:break-all}
.gsp-dir-note{font-size:11.5px;color:var(--gsp-text3);padding:2px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-dir-found{color:var(--gsp-accent)}
.gsp-dir-list{max-height:240px;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column;gap:2px;margin:4px 0 8px;min-width:0}
.gsp-dir-row{display:flex;align-items:center;gap:8px;width:100%;max-width:100%;box-sizing:border-box;text-align:left;padding:4px 8px;border:0;border-radius:var(--gsp-radius-control);background:transparent;color:var(--gsp-text);font:inherit;font-size:12.5px;cursor:pointer;overflow:hidden}
.gsp-dir-row:hover{background:var(--gsp-elevated)}
.gsp-dir-row.gsp-is-repo{font-weight:600}
.gsp-dir-icon{color:var(--gsp-text3)}
.gsp-dir-row.gsp-is-repo .gsp-dir-icon{color:var(--gsp-accent)}
.gsp-dir-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-dir-foot{display:flex;justify-content:flex-end;gap:8px;min-width:0}
.gsp-dir-row{display:flex;align-items:center;gap:2px;padding:0 2px 0 0;background:transparent;border:0;width:100%;max-width:100%;box-sizing:border-box}
.gsp-dir-main{display:flex;align-items:center;gap:8px;flex:1;min-width:0;padding:4px 8px;border:0;border-radius:var(--gsp-radius-control);background:transparent;color:var(--gsp-text);font:inherit;font-size:12.5px;cursor:pointer;text-align:left;overflow:hidden}
.gsp-dir-row:hover .gsp-dir-main{background:var(--gsp-elevated)}
.gsp-dir-row.gsp-sel .gsp-dir-main{background:var(--gsp-elevated);box-shadow:inset 0 0 0 1px var(--gsp-accent)}
.gsp-dir-enter{display:inline-flex;align-items:center;gap:4px;flex:none;border:0;background:transparent;color:var(--gsp-text2);border-radius:var(--gsp-radius-control);font:inherit;font-size:11px;line-height:20px;padding:0 8px;cursor:pointer}
.gsp-dir-enter:hover{color:var(--gsp-accent);border-color:var(--gsp-accent)}
.gsp-dir-actions{display:flex;gap:8px;justify-content:flex-end;align-items:center;margin-top:2px}
.gsp-btn.gsp-mini-btn{padding:4px 8px;font-size:11.5px}
.gsp-cwd{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:144px;height:28px;padding:0 8px;border-radius:var(--gsp-radius-control);border:0;background:var(--gsp-surface);color:var(--gsp-text2);font:inherit;font-size:12px;cursor:pointer}
.gsp-cwd-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-cwd:hover{color:var(--gsp-text);background:var(--gsp-elevated)}
.gsp-pill.gsp-repo{color:var(--gsp-success)}
.gsp-dir-crumb{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
`

    // 工作台与详情视图共用的卡片、按钮和状态色。
    const GSP_HUB_CSS = `
.gsp-repo-branch{display:flex;align-items:center;flex:1 1 auto;gap:4px;min-width:0}
.gsp-repo-branch button{flex:0 1 auto;min-width:0;max-width:100%;height:24px;border-radius:var(--gsp-radius-pill)}
.gsp-branch-pill,.gsp-dock-run,.gsp-text-btn,.gsp-head-tool,.gsp-head-sync{display:inline-flex;align-items:center;justify-content:center;gap:4px;color:var(--gsp-text2);font:inherit;border:0;background:transparent;cursor:pointer}
.gsp-branch-pill{padding:0 6px;color:color-mix(in srgb, var(--gsp-teal) 65%, var(--gsp-text));background:color-mix(in srgb, var(--gsp-teal) 12%, transparent);font:11px var(--gsp-mono)}
.gsp-head-tool,.gsp-head-sync{height:28px;min-width:24px;padding:2px 4px;border-radius:7px;flex:none}
.gsp-head-sync{gap:2px}
.gsp-head-tool:hover,.gsp-head-sync:hover,.gsp-text-btn:hover,.gsp-branch-pill:hover{background:var(--gsp-elevated);color:var(--gsp-text)}
.gsp-sync-counts{display:inline-flex;align-items:center;align-self:flex-start;gap:1px;padding:0 2px;font-size:10px;line-height:14px;white-space:nowrap;color:var(--gsp-accent)}
.gsp-head .gsp-mode{gap:0;padding:2px;border-radius:var(--gsp-radius-pill)}
.gsp-head .gsp-mode-btn{padding:2px 5px;font-size:11px;line-height:18px;border-radius:var(--gsp-radius-pill)}
.gsp-popover{position:absolute;inset-inline:8px;top:calc(100% - 1px);z-index:2;max-width:360px;max-height:min(65vh,460px);overflow:auto;overscroll-behavior:contain;padding:8px;background:var(--gsp-surface);border:1px solid var(--gsp-border);border-radius:var(--gsp-radius-card);box-shadow:0 8px 24px var(--gsp-border2)}
.gsp-popover .gsp-dirpick{margin:0;padding:4px}.gsp-popover .gsp-branch-list{max-height:180px}
.gsp-branch-heading,.gsp-branch-choice{display:flex;align-items:center;gap:4px}.gsp-branch-heading{justify-content:space-between}.gsp-branch-choice .gsp-branch-row{width:auto;min-width:0;flex:1;justify-content:flex-start}.gsp-branch-choice>.gsp-text-btn{flex:none}
.gsp-branch-caption{color:var(--gsp-text2);font-size:12px;overflow-wrap:anywhere;padding:4px}
.gsp-popover summary{cursor:pointer}.gsp-pop-actions,.gsp-dock-chips,.gsp-files-foot{display:flex;align-items:center;flex-wrap:wrap;gap:4px}
.gsp-pop-actions{margin-top:8px}
.gsp-tabs{flex:none;display:flex;gap:4px;margin:8px 12px;padding:3px;border-radius:10px;background:var(--gsp-surface)}
.gsp-tabs button{flex:1;min-width:0;min-height:28px;padding:2px 4px;border:0;border-radius:7px;font:inherit;font-weight:500;font-size:12px;color:var(--gsp-text2);background:transparent;cursor:pointer}
.gsp-tabs button[aria-selected="true"]{background:var(--gsp-bg);box-shadow:0 1px 4px var(--gsp-border);color:var(--gsp-text);font-weight:650}
.gsp-tabs button:hover{color:var(--gsp-text);background:var(--gsp-elevated)}
.gsp-vault-head{display:flex;align-items:center;justify-content:space-between;gap:4px;padding:0 12px 4px;flex-wrap:wrap}
.gsp-tabs-inner{margin:0}.gsp-tabs-inner button{flex:auto;padding:2px 8px;min-height:24px}
.gsp-pane{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;overflow:auto;overscroll-behavior:contain}
.gsp-workspace{gap:12px;padding:0 12px 12px}
.gsp-workspace>*{flex:none;min-width:0}
.gsp-command-dock{container-type:inline-size;display:flex;flex-direction:column;gap:8px;padding:12px;min-width:0;background:var(--gsp-surface);border-radius:var(--gsp-radius-card)}
.gsp-dock-heading,.gsp-files-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gsp-dock-heading{justify-content:space-between}.gsp-dock-heading strong,.gsp-files-head strong{font-weight:650;font-size:13px}
.gsp-text-btn{padding:2px 4px;border-radius:7px;min-height:24px;font-size:12px}
.gsp-dock-input{display:flex;align-items:center;gap:4px;padding:2px 4px;background:var(--gsp-bg);border:1px solid var(--gsp-border2);border-radius:var(--gsp-radius-control)}
.gsp-dock-input:focus-within{outline:1px solid var(--gsp-accent)}
.gsp-dock-input .gsp-input{flex:1;min-width:0;min-height:32px;padding:4px;border:0;background:transparent;outline:none}
.gsp-dock-input select{max-width:35%;font:inherit;font-size:11px;color:var(--gsp-text2);background:var(--gsp-surface);padding:2px;border:0;border-radius:7px}
.gsp-dock-chips .gsp-ai-chip{display:inline-flex;align-items:center;gap:4px;margin:0;background:var(--gsp-bg)}
.gsp-dock-actions{position:relative;display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.gsp-hub-primary{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:36px;min-width:0;max-width:100%;padding:4px 10px;border:0;border-radius:var(--gsp-radius-control);font:inherit;font-weight:600;cursor:pointer;background:color-mix(in srgb, var(--gsp-tone) 14%, var(--gsp-surface));color:color-mix(in srgb, var(--gsp-tone) 60%, var(--gsp-text));box-shadow:inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-on-color,var(--gsp-bg)) 20%, transparent)}
.gsp-hub-primary:hover{background:color-mix(in srgb, var(--gsp-tone) 20%, var(--gsp-surface))}
.gsp-dock-run{min-height:28px;padding:2px 8px;border-radius:var(--gsp-radius-pill);background:var(--gsp-elevated);font-size:12px}
.gsp-dock-style{min-width:0;max-width:100%}.gsp-dock-style .gsp-style-bar{margin:0}.gsp-dock-style .gsp-style-pill{max-width:124px;font-size:11px}
.gsp-dock-style .gsp-style-pop{position:absolute;inset-inline:0;top:100%;margin:4px 0 0;z-index:1;box-shadow:0 4px 12px var(--gsp-border2)}
.gsp-dock-label,.gsp-style-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@container (min-width:268px){
  .gsp-dock-actions{display:grid;grid-template-columns:minmax(0,max-content) minmax(0,max-content) minmax(48px,1fr)}
  .gsp-dock-actions>button{min-width:0}
  .gsp-dock-style .gsp-style-pill{max-width:min(100%,124px)}
}
.gsp-dock-scope,.gsp-dock-status{color:var(--gsp-text2);font-size:11.5px}
.gsp-command-dock .gsp-nl-prev{margin:0;background:var(--gsp-bg)}
.gsp-hub-diff,.gsp-hub-latest time{font:11.5px var(--gsp-mono);font-variant-numeric:tabular-nums}
.gsp-hub-diff{display:flex;gap:4px}
.gsp-hero-clean{color:var(--gsp-success)}.gsp-hero-add{color:var(--gsp-add)}.gsp-hero-del{color:var(--gsp-del)}
.gsp-hub-latest{display:flex;align-items:center;width:100%;border:0;background:transparent;text-align:start;padding:4px 0;font:inherit;cursor:pointer;gap:8px;color:var(--gsp-text3);font-size:12px;min-width:0;margin-top:8px}
.gsp-hub-latest:hover .gsp-hub-subject{color:var(--gsp-accent)}
.gsp-hub-latest>span:first-child,.gsp-hub-latest time{flex:none}
.gsp-hub-subject{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--gsp-text2)}
.gsp-aibar-ctx>.gsp-icon{margin-inline-end:4px}
.gsp-files-head{padding:4px 0 8px}.gsp-files-head .gsp-toggleset{margin-inline-start:auto}
.gsp-file-tree{min-width:0}.gsp-files-foot{margin-top:8px;border-top:1px solid var(--gsp-border);padding-top:4px}
.gsp-tile-main{font-weight:600;font-size:14px;line-height:1.35}
.gsp-tone-save{--gsp-tone:var(--gsp-success)}
.gsp-tone-ai{--gsp-tone:var(--gsp-text2)}
.gsp-tone-primary{--gsp-tone:var(--gsp-accent)}
.gsp-tone-branch{--gsp-tone:var(--gsp-teal)}
.gsp-tone-warn{--gsp-tone:var(--gsp-warn)}
.gsp-tone-danger{--gsp-tone:var(--gsp-danger)}
.gsp-tone-neutral{--gsp-tone:var(--gsp-text2)}
.gsp-guard{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;margin:0 -12px -12px;padding:6px 12px;border-radius:0 0 var(--gsp-radius-card) var(--gsp-radius-card);background:color-mix(in srgb, var(--gsp-success) 11%, var(--gsp-surface));font-size:12px;color:var(--gsp-text2)}
.gsp-guard-x{min-width:0;overflow-wrap:anywhere}
.gsp-guard>.gsp-guard-x{flex:1 1 auto}
.gsp-guard-confirm{display:flex;flex-direction:column;gap:4px;padding:12px;border-radius:var(--gsp-radius-card);background:color-mix(in srgb, var(--gsp-warn) 8%, var(--gsp-surface))}
.gsp-guard-confirm .gsp-guard-title{font-weight:600;color:var(--gsp-text)}
.gsp-guard-safe{color:var(--gsp-success);font-size:11.5px}
.gsp-guard-actions{display:flex;gap:4px;flex-wrap:wrap}
.gsp-guard .gsp-text-btn{gap:2px;padding-inline:2px}
.gsp-tray{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:var(--gsp-radius-card);background:var(--gsp-surface);max-height:48vh;overflow:auto;flex:none}
.gsp-tray-head{display:flex;align-items:center;gap:8px;min-width:0}
.gsp-tray-title{font-weight:600;color:var(--gsp-text);font-size:13px}
.gsp-tray-count{padding:0 8px;border-radius:var(--gsp-radius-pill);background:color-mix(in srgb, currentColor 12%, transparent);color:var(--gsp-text2);font-size:11px;line-height:16px}
.gsp-tray-sp{flex:1}
.gsp-tray-list{display:flex;flex-direction:column;gap:8px}
.gsp-review-page>.gsp-tray{flex:1;max-height:none;min-height:0;border:0;border-radius:0;background:var(--gsp-bg)}
.gsp-review-page>.gsp-tray>.gsp-tray-head{display:none}
.gsp-tray-card{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:10px;border-inline-start:2px solid var(--gsp-purple);background:var(--gsp-bg)}
.gsp-review-page .gsp-tray-card{background:var(--gsp-surface)}
.gsp-tray-card.gsp-danger{border-inline-start-color:var(--gsp-danger);background:color-mix(in srgb, var(--gsp-danger) 6%, var(--gsp-surface))}
.gsp-prop-head{display:flex;align-items:flex-start;gap:8px;min-width:0}
.gsp-prop-title{font-weight:600;font-size:13px;color:var(--gsp-text);min-width:0}
.gsp-prop-sub{font-size:11.5px;color:var(--gsp-text2)}
.gsp-prop-groups{display:flex;flex-direction:column;gap:8px}
.gsp-prop-group{display:flex;flex-direction:column;gap:8px;padding:8px;border-radius:10px;background:var(--gsp-surface)}
.gsp-prop-check{display:flex;align-items:center;gap:8px;font-size:12px;min-width:0}
.gsp-prop-body{display:flex;flex-direction:column;gap:4px;min-width:0}
.gsp-prop-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.gsp-prop-msg{flex:1;min-width:0}
.gsp-prop-reason{font-size:11.5px;color:var(--gsp-text3)}
.gsp-prop-files{display:flex;flex-wrap:wrap;gap:4px}
.gsp-prop-file{padding:0 4px;border-radius:5px;background:var(--gsp-elevated);color:var(--gsp-text2);font-family:var(--gsp-mono);font-size:11px;line-height:16px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-prop-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gsp-prop-ignore{color:var(--gsp-text3)}
.gsp-prop-exclude{display:flex;flex-direction:column;gap:4px;padding:8px;border-radius:10px;background:color-mix(in srgb, var(--gsp-warn) 8%, var(--gsp-surface))}
.gsp-prop-exclude-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11.5px}
.gsp-ai-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:var(--gsp-radius-pill);background:color-mix(in srgb, currentColor 10%, transparent);color:var(--gsp-text2);font-size:12px;font-weight:600}
.gsp-ai-reason{font-size:11.5px;color:var(--gsp-text2);margin-top:2px}
.gsp-ai-custom{margin:4px 0;padding:8px;border-radius:var(--gsp-radius-control);background:var(--gsp-elevated);font-family:var(--gsp-mono);font-size:11.5px;white-space:pre-wrap;overflow:auto;max-height:160px}
.gsp-cai{display:flex;flex-direction:column;gap:4px;margin-top:8px;padding:8px;border-radius:10px;border-inline-start:2px solid var(--gsp-purple);background:var(--gsp-surface)}
.gsp-cai-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gsp-agent-note{display:flex;flex-direction:column;gap:4px;padding:8px 12px;border-bottom:1px solid var(--gsp-border);background:color-mix(in srgb, var(--gsp-accent) 7%, var(--gsp-surface));font-size:12px;color:var(--gsp-text2);flex:none}
.gsp-agent-note-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.gsp-agent-note.gsp-ok{background:color-mix(in srgb, var(--gsp-success) 9%, var(--gsp-surface));color:var(--gsp-success)}
.gsp-agent-note textarea{width:100%;box-sizing:border-box;min-height:54px;resize:vertical;font-family:var(--gsp-mono);font-size:11.5px}
.gsp-subpage{display:flex;flex-direction:column;flex:1;min-height:0}
.gsp-subbar{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--gsp-border);flex:none;min-width:0}
.gsp-subbar-title{flex:1;font-weight:600;font-size:14px;color:var(--gsp-text);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-files-ctx{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;border-bottom:1px solid var(--gsp-border);flex:none;background:var(--gsp-surface);font-size:12px}
.gsp-files-ctx:empty{display:none}
.gsp-batchbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gsp-batchbar-n{font-weight:600;color:var(--gsp-text2)}
.gsp-branch-list{display:flex;flex-direction:column;gap:4px;overflow:auto;min-height:0}
.gsp-branch-row{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:36px;padding:8px 12px;border:0;border-radius:10px;background:var(--gsp-surface);color:var(--gsp-text);font:inherit;cursor:pointer;text-align:left}
.gsp-branch-row:hover{background:var(--gsp-elevated)}
.gsp-branch-name{font-family:var(--gsp-mono);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-branch-go{color:var(--gsp-accent);flex:none;font-size:12px}
.gsp-set-card{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:var(--gsp-radius-card);background:var(--gsp-surface)}
.gsp-set-row{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:44px;padding:12px 0;border:0;border-bottom:1px solid var(--gsp-border);background:transparent;color:var(--gsp-text);font:inherit;font-size:13px;cursor:pointer;text-align:left}
.gsp-set-row:last-child{border-bottom:0}
.gsp-set-row:hover{color:var(--gsp-accent)}
.gsp-set-hint{font-size:11.5px;color:var(--gsp-text3)}
.gsp-btn[class*="gsp-tone-"]{border-color:transparent;color:color-mix(in srgb, var(--gsp-tone) 74%, var(--gsp-text));background:color-mix(in srgb, var(--gsp-tone) 10%, var(--gsp-bg))}
.gsp-btn.gsp-tone-save{background:color-mix(in srgb, var(--gsp-success) 14%, var(--gsp-bg))}
.gsp-btn[class*="gsp-tone-"]:hover:enabled{background:color-mix(in srgb, var(--gsp-tone) 16%, var(--gsp-surface))}
.gsp-btn.gsp-btn-view{border-color:var(--gsp-border);color:var(--gsp-text2);background:transparent}
.gsp-btn.gsp-btn-view:hover{color:var(--gsp-text);border-color:var(--gsp-border2);background:var(--gsp-elevated)}
.gsp-rescue{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:var(--gsp-radius-card);border-inline-start:2px solid var(--gsp-warn);background:color-mix(in srgb, var(--gsp-warn) 8%, var(--gsp-surface));flex:none}
.gsp-rescue.gsp-detached{border-inline-start-color:var(--gsp-danger);background:color-mix(in srgb, var(--gsp-danger) 8%, var(--gsp-surface))}
.gsp-rescue-title{font-weight:600;font-size:13px;line-height:1.45;color:var(--gsp-text)}
.gsp-rescue-body{font-size:11.5px;line-height:1.55;color:var(--gsp-text2)}
.gsp-rescue-actions{display:flex;flex-wrap:wrap;gap:8px}
.gsp-safety{display:flex;flex-direction:column;gap:8px;margin:8px 12px;padding:12px;border-radius:var(--gsp-radius-card);border-inline-start:2px solid var(--gsp-warn);background:color-mix(in srgb, var(--gsp-warn) 8%, var(--gsp-surface));flex:none}
.gsp-safety-list{display:flex;flex-direction:column;gap:4px;max-height:180px;overflow:auto}
.gsp-safety-row{display:flex;align-items:baseline;gap:8px;min-width:0;font-size:11.5px;color:var(--gsp-text2)}
.gsp-safety-tag{flex:none;padding:0 8px;border-radius:var(--gsp-radius-pill);background:color-mix(in srgb, currentColor 12%, transparent);color:var(--gsp-warn);font-size:11px;line-height:16px}
.gsp-safety-path{min-width:0;font-family:var(--gsp-mono);color:var(--gsp-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-safety-reason{flex:none;color:var(--gsp-text3)}
.gsp-safety-actions{display:flex;flex-wrap:wrap;gap:8px}
.gsp-safety-err{color:var(--gsp-danger);font-size:11.5px}
/* ── 阶段 2：随手问 AI / 提议微调 ─────────────────────────────────────────── */
.gsp-aibar{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding:8px 12px;border-top:1px solid var(--gsp-border);background:var(--gsp-surface);flex:none;min-width:0}
.gsp-aibar-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.gsp-aibar-badge{display:inline-flex;align-items:center;gap:4px;flex:none;color:var(--gsp-text);font-size:12px;font-weight:600}
.gsp-aibar-ctx{min-width:0;flex:1;font-size:11px;color:var(--gsp-text3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-aibar-chips{display:flex;flex-wrap:wrap;gap:8px}
.gsp-ai-chip{flex:none;max-width:100%;padding:4px 8px;border:0;border-radius:var(--gsp-radius-control);background:var(--gsp-bg);color:var(--gsp-text2);font:inherit;font-size:12px;line-height:16px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-ai-chip:hover:not(:disabled){background:var(--gsp-elevated);color:var(--gsp-text)}
.gsp-ai-chip:disabled{opacity:.5;cursor:default}
.gsp-aibar-input{display:flex;align-items:center;gap:8px;min-width:0}
.gsp-aibar-input .gsp-input{flex:1;min-width:0}
.gsp-refine{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--gsp-border)}
.gsp-refine-row{display:flex;flex-wrap:wrap;gap:8px}
.gsp-refine .gsp-input{flex:1;min-width:0}
.gsp-ai-cta{color:var(--gsp-text);background:var(--gsp-surface)}
.gsp-ai-cta:hover:not(:disabled){background:var(--gsp-elevated)}
.gsp-agent-note.gsp-pre{align-items:flex-start}
.gsp-agent-prompt{width:100%;max-height:180px;overflow:auto;margin:4px 0 0;padding:8px 12px;border:1px solid var(--gsp-border);border-radius:8px;background:var(--gsp-bg);color:var(--gsp-text2);font-family:var(--gsp-mono);font-size:11px;line-height:1.5;white-space:pre-wrap;word-break:break-word}
.gsp-style-wrap{display:flex;flex-direction:column;gap:8px;min-width:0}
.gsp-style-opts{display:flex;flex-wrap:wrap;gap:8px}
.gsp-style-opt{padding:4px 8px;border:1px solid var(--gsp-border);border-radius:8px;background:var(--gsp-bg);color:var(--gsp-text2);font:inherit;font-size:12px;cursor:pointer;text-align:left;transition:border-color .12s ease}
.gsp-style-opt:hover:not(:disabled){background:var(--gsp-elevated);color:var(--gsp-text)}
.gsp-style-opt.gsp-on{border-color:var(--gsp-border);background:color-mix(in srgb,var(--gsp-accent) 12%,var(--gsp-bg));color:var(--gsp-text);font-weight:600}
.gsp-style-ex{font-size:11px;color:var(--gsp-text3);font-family:var(--gsp-mono);overflow-wrap:anywhere}
.gsp-style-custom{display:flex;flex-direction:column;gap:8px;padding:8px;border-radius:10px;background:var(--gsp-bg)}
.gsp-style-custom-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gsp-style-custom-row .gsp-input{flex:1;min-width:140px}
.gsp-style-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;font-size:11.5px;color:var(--gsp-text2);min-width:0}
.gsp-style-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border:0;border-radius:var(--gsp-radius-pill);background:color-mix(in srgb, currentColor 10%, transparent);color:var(--gsp-text2);font:inherit;font-size:11.5px;line-height:18px;cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-style-pill:hover{border-color:var(--gsp-accent);color:var(--gsp-accent)}
.gsp-style-pop{margin-top:8px;padding:12px;border-radius:10px;background:var(--gsp-elevated)}
`

    // 确认框出现时的边缘流光：短时两轮提示「这里要你确认」，然后自行淡出。
    // 用 @property 注册角度才能平滑旋转 conic-gradient；不支持时只剩整圈淡入淡出。
    const GSP_ATTN_CSS = `
@property --gsp-attn-turn{syntax:"<angle>";inherits:false;initial-value:0deg}
.gsp-attn{position:relative}
.gsp-attn::before{content:"";position:absolute;inset:0;z-index:1;border-radius:inherit;padding:1px;pointer-events:none;opacity:0;background:conic-gradient(from var(--gsp-attn-turn),transparent 12%,var(--gsp-accent),var(--gsp-purple),var(--gsp-teal),transparent 80%);-webkit-mask:linear-gradient(currentColor 0 0) content-box,linear-gradient(currentColor 0 0);-webkit-mask-composite:xor;mask:linear-gradient(currentColor 0 0) content-box,linear-gradient(currentColor 0 0);mask-composite:exclude;animation:gsp-attn-ring 1.15s ease-in-out 2}
@keyframes gsp-attn-ring{0%{opacity:0;--gsp-attn-turn:0deg}12%,72%{opacity:.55}100%{opacity:0;--gsp-attn-turn:360deg}}
/* 确认彩边按产品要求始终播放，不跟随系统“减少动态效果”。 */
`

    function GSPStyles() {
      return h('style', null, GSP_CSS + GSP_GRAPH_CSS + GSP_P3_CSS + GSP_MAP_CSS + GSP_DIR_CSS + GSP_HUB_CSS + GSP_ATTN_CSS)
    }

    // ── 版本时空树（Commit DAG）文案 ────────────────────────────────────────────
    // 与 DICTS 合并；沿用同样的 "plain / .git" 成对约定，切换模式时整块联动。
    const GRAPH_DICTS = {
      zh: {
        'graph.scopeAll': '全部世界线',
        'graph.scopeAll.git': '--all',
        'graph.scopeCurrent': '仅当前分支',
        'graph.scopeCurrent.git': 'HEAD only',
        'graph.search': '搜索存档说明…',
        'graph.branchFilter': '按分支筛选',
        'graph.allBranches': '全部分支',
        'graph.fold': '折叠长线',
        'graph.fold.git': '折叠线性段',
        'graph.unfold': '展开全部',
        'graph.showing': '显示 {n} 颗存档',
        'graph.hidden': '已收起 {n} 颗',
        'graph.empty': '还没有任何存档',
        'graph.emptyHint': '点上面的「保存当前进度（存档）」，这里会长出你的第一颗存档节点。',
        'graph.noMatch': '没有匹配的存档',
        'graph.wipTitle': '进行中 · {n} 处未存档改动',
        'graph.wipNode': '进行中',
        'graph.wipGo': '去处理',
        'graph.here': '你在这里',
        'graph.mergeTag': '合并点',
        'graph.noSubject': '（没有说明）',
        'graph.fileCount': '{n} 个文件',
        'graph.drawer': '这颗存档能做什么',
        'graph.drawer.openCopy': '从此处开新副本',
        'graph.drawer.openCopy.git': 'git checkout -b',
        'graph.drawer.load': '读档',
        'graph.drawer.load.git': 'read-tree {hash} + checkout-index',
        'graph.drawer.loadSave': '读档并新建存档',
        'graph.drawer.loadSave.git': 'checkout-index + commit',
        'graph.drawer.loadHint': '读档会把文件恢复到所选版本。',
        'graph.drawer.keepCurrentSave': '当前存档 #{n} 和其他已有存档都会保留。',
        'graph.drawer.keepSaves': '所有已有存档都会保留。',
        'graph.drawer.compare': '设为对比基准',
        'graph.drawer.compare.git': 'git diff <基准>..<目标>',
        'graph.drawer.compareTo': '与此对比',
        'graph.drawer.compareTo.git': 'git diff',
        'graph.drawer.tag': '打里程碑',
        'graph.drawer.tag.git': 'git tag',
        'graph.drawer.files': '这次存档改了什么',
        'graph.drawer.files.git': 'git show --stat',
        'graph.drawer.restoreFile': '恢复到这一版',
        'graph.drawer.restoreFile.git': 'git checkout <存档> -- <文件>',
        'graph.drawer.close': '收起',
        'graph.undo.action': '撤回刚才这次存档（保留代码）',
        'graph.undo.action.git': 'git reset --soft HEAD~1',
        'graph.undo.confirmTitle': '撤回『{subject}』这次存档？',
        'graph.undo.confirmBody': '你的文件会保持现在的样子，已经选入存档的内容也会保留。',
        'graph.undo.confirm': '确认撤回',
        'graph.undo.cancel': '取消',
        'graph.undo.busy': '正在撤回…',
        'graph.undo.failed': '撤回失败：{msg}',
        'graph.undo.done': '已撤回，代码改动都还在',
        'graph.undo.refreshFailed': '已撤回，刷新历史失败',
        'graph.undo.reload': '重新加载',
        'graph.undo.err.stale': '存档记录有变化，请刷新后重试',
        'graph.undo.err.pushed': '这次存档已经推送，不能只在本地撤回',
        'graph.undo.err.no-parent': '首次提交或父提交缺失，不能撤回',
        'graph.undo.err.merge': '合并提交不能撤回',
        'graph.undo.err.in-progress': '仓库里有未完成的 Git 操作，请先处理完',
        'graph.undo.err.detached': '当前不在任何分支上，不能撤回',
        'graph.undo.err.empty': '仓库还没有提交，不能撤回',
        'graph.undo.err.remote': '无法查询本地已知的远端分支，已停止撤回',
        'graph.undo.err.reset': 'Git 撤回失败，仓库状态未变',
        'graph.undo.err.notrepo': '当前目录不是 Git 仓库',
        'graph.undo.err.generic': '撤回失败，请重试',
        'graph.amend.action': '并入这笔存档',
        'graph.amend.action.git': 'git commit --amend',
        'graph.amend.ask': '把当前改动并入 #{n}？不会产生新的存档。',
        'graph.amend.keepHint': '留空则保留原说明',
        'graph.amend.placeholder': '可选：新的存档说明',
        'graph.amend.scope.staged': '将并入已暂存的 {n} 个文件',
        'graph.amend.scope.all': '将并入全部 {n} 处改动（含未暂存与未跟踪文件）',
        'graph.amend.scope.message': '不改动文件，仅修改提交说明',
        'graph.amend.scope.nothing': '没有可并入的改动',
        'graph.amend.stale': '记录有变化，请重新打开',
        'graph.amend.confirm': '确认并入',
        'graph.amend.cancel': '取消',
        'graph.amend.busy': '正在并入…',
        'graph.amend.done': '已并入存档 #{n}',
        'graph.cmp.title': '穿越对比',
        'graph.cmp.base': '基准',
        'graph.cmp.target': '对比',
        'graph.cmp.clear': '取消对比',
        'graph.cmp.same': '这两颗存档的内容完全一样',
        'graph.cmp.pick': '先点一颗存档的「设为对比基准」，再点另一颗的「与此对比」。',
        'graph.cmp.files': '{n} 个文件不同',
        'graph.tag.title': '给这颗存档起个里程碑名字',
        'graph.tag.ph': '例如 v1.0-可以交付',
        'graph.tag.create': '创建里程碑',
        'graph.tag.hint': '里程碑只是给存档贴个好看的标签，随时能删，不影响代码。',
        'graph.tag.bad': '名字不合法：不能有空格、斜杠等特殊字符。',
        'graph.heat': '最近三周的推进节奏',
        'graph.heat.tags': '{n} 个里程碑',
        'graph.heat.commits': '{n} 次存档',
        'graph.shield.clean': '一切安好，没有待存改动',
        'graph.shield.light': '有 {n} 处改动，随时可以存个档',
        'graph.shield.heavy': '改动不少了（{n} 个文件），建议先存个档',
        'graph.shield.conflict': '有 {n} 个文件冲突，别担心，下面有提示',
        'graph.quickSave': '快速存档',
        'graph.quickSave.git': '直接提交',
        'graph.cat.hint': '给存档加个分类前缀（可选）',
        'graph.cat.feature': '✨ 新功能',
        'graph.cat.fix': '🐛 修问题',
        'graph.cat.exp': '🧪 做实验',
        'graph.cat.chore': '🧹 整理',
        'graph.echo': '刚刚替你执行了：',
        'graph.echoClose': '知道了',
        'graph.needBase': '先选一颗存档作为基准',
        'graph.restored': '已把 {p} 恢复到 #{n}',
        'graph.loading': '正在读取存档树…',
        'graph.err': '读取存档树失败',
      },
      en: {
        'graph.scopeAll': 'All timelines',
        'graph.scopeAll.git': '--all',
        'graph.scopeCurrent': 'Current branch only',
        'graph.scopeCurrent.git': 'HEAD only',
        'graph.search': 'Search saves…',
        'graph.branchFilter': 'Filter by lane',
        'graph.allBranches': 'All lanes',
        'graph.fold': 'Fold linear runs',
        'graph.fold.git': 'fold linear runs',
        'graph.unfold': 'Expand all',
        'graph.showing': '{n} saves',
        'graph.hidden': '{n} folded',
        'graph.empty': 'No saves yet',
        'graph.emptyHint': 'Hit “Save progress” above and your first save node will grow here.',
        'graph.noMatch': 'No matching saves',
        'graph.wipTitle': 'In progress · {n} uncommitted changes',
        'graph.wipNode': 'WIP',
        'graph.wipGo': 'Review',
        'graph.here': 'You are here',
        'graph.mergeTag': 'merge',
        'graph.noSubject': '(no subject)',
        'graph.fileCount': '{n} files',
        'graph.drawer': 'What you can do with this save',
        'graph.drawer.openCopy': 'New save slot from here',
        'graph.drawer.openCopy.git': 'git checkout -b',
        'graph.drawer.load': 'Load save',
        'graph.drawer.load.git': 'read-tree {hash} + checkout-index',
        'graph.drawer.loadSave': 'Load and create a new save',
        'graph.drawer.loadSave.git': 'checkout-index + commit',
        'graph.drawer.loadHint': 'Loading restores your files to the selected version.',
        'graph.drawer.keepCurrentSave': 'Your current save #{n} and all other saves will be kept.',
        'graph.drawer.keepSaves': 'All existing saves will be kept.',
        'graph.drawer.compare': 'Set as compare base',
        'graph.drawer.compare.git': 'git diff <base>..<target>',
        'graph.drawer.compareTo': 'Compare with this',
        'graph.drawer.compareTo.git': 'git diff',
        'graph.drawer.tag': 'Mark milestone',
        'graph.drawer.tag.git': 'git tag',
        'graph.drawer.files': 'What this save changed',
        'graph.drawer.files.git': 'git show --stat',
        'graph.drawer.restoreFile': 'Restore this version',
        'graph.drawer.restoreFile.git': 'git checkout <save> -- <file>',
        'graph.drawer.close': 'Collapse',
        'graph.undo.action': 'Undo this save (keep your files)',
        'graph.undo.action.git': 'git reset --soft HEAD~1',
        'graph.undo.confirmTitle': 'Undo the save “{subject}”?',
        'graph.undo.confirmBody': 'Your files stay exactly as they are now, and anything already included in the save stays included.',
        'graph.undo.confirm': 'Undo save',
        'graph.undo.cancel': 'Cancel',
        'graph.undo.busy': 'Undoing…',
        'graph.undo.failed': 'Undo failed: {msg}',
        'graph.undo.done': 'Undone — your file changes are all still here',
        'graph.undo.refreshFailed': 'Undone, but refreshing history failed',
        'graph.undo.reload': 'Reload',
        'graph.undo.err.stale': 'The save record changed — refresh and try again',
        'graph.undo.err.pushed': 'This save was already pushed; it cannot be undone only locally',
        'graph.undo.err.no-parent': 'The first save or a missing parent cannot be undone',
        'graph.undo.err.merge': 'Merge commits cannot be undone',
        'graph.undo.err.in-progress': 'A Git operation is still in progress — finish it first',
        'graph.undo.err.detached': 'You are not on a branch, so this save cannot be undone',
        'graph.undo.err.empty': 'This repository has no commits yet',
        'graph.undo.err.remote': 'Could not check local remote branches — undo stopped',
        'graph.undo.err.reset': 'Git undo failed; the repository was left unchanged',
        'graph.undo.err.notrepo': 'This folder is not a Git repository',
        'graph.undo.err.generic': 'Undo failed — please try again',
        'graph.amend.action': 'Amend this save',
        'graph.amend.action.git': 'git commit --amend',
        'graph.amend.ask': 'Fold current changes into #{n}? No new save is created.',
        'graph.amend.keepHint': 'Leave empty to keep the current message',
        'graph.amend.placeholder': 'Optional: new save message',
        'graph.amend.scope.staged': 'Will fold {n} staged file(s)',
        'graph.amend.scope.all': 'Will fold all {n} change(s), including unstaged and untracked files',
        'graph.amend.scope.message': 'No file changes — message only',
        'graph.amend.scope.nothing': 'Nothing to fold',
        'graph.amend.stale': 'This record changed — reopen this card',
        'graph.amend.confirm': 'Amend',
        'graph.amend.cancel': 'Cancel',
        'graph.amend.busy': 'Amending…',
        'graph.amend.done': 'Amended save #{n}',
        'graph.cmp.title': 'Time-travel compare',
        'graph.cmp.base': 'base',
        'graph.cmp.target': 'target',
        'graph.cmp.clear': 'Clear compare',
        'graph.cmp.same': 'These two saves are identical',
        'graph.cmp.pick': 'Set one save as the base, then hit “Compare with this” on another.',
        'graph.cmp.files': '{n} files differ',
        'graph.tag.title': 'Name this save as a milestone',
        'graph.tag.ph': 'e.g. v1.0-shippable',
        'graph.tag.create': 'Create milestone',
        'graph.tag.hint': 'A milestone is just a pretty label on a save — safe to delete.',
        'graph.tag.bad': 'Invalid name: no spaces or special characters.',
        'graph.heat': 'Last three weeks of progress',
        'graph.heat.tags': '{n} milestones',
        'graph.heat.commits': '{n} saves',
        'graph.shield.clean': 'All good, nothing to save',
        'graph.shield.light': '{n} changes ready to save',
        'graph.shield.heavy': 'Quite a few changes ({n} files) — save soon',
        'graph.shield.conflict': '{n} conflicted files — see the hint below',
        'graph.quickSave': 'Quick save',
        'graph.quickSave.git': 'Commit now',
        'graph.cat.hint': 'Prefix this save with a category (optional)',
        'graph.cat.feature': '✨ feature',
        'graph.cat.fix': '🐛 fix',
        'graph.cat.exp': '🧪 experiment',
        'graph.cat.chore': '🧹 cleanup',
        'graph.echo': 'Just ran for you:',
        'graph.echoClose': 'Got it',
        'graph.needBase': 'Pick a save as the compare base first',
        'graph.restored': 'Restored {p} to #{n}',
        'graph.loading': 'Reading the save tree…',
        'graph.err': 'Failed to read the save tree',
      },
    }
    Object.assign(DICTS.zh, GRAPH_DICTS.zh)
    Object.assign(DICTS.en, GRAPH_DICTS.en)

    // ── 版本树样式（纯 CSS 动效，按产品要求始终播放）──────────────────────────
    const GSP_GRAPH_CSS = `
.gsp-shield{width:16px;height:16px;flex:none;display:block}
.gsp-echo{display:flex;align-items:center;gap:8px;margin:8px 8px 0;padding:4px 8px;border-radius:8px;background:var(--gsp-elevated);color:var(--gsp-text2);font-size:11.5px;flex:none}
.gsp-echo code{font-family:var(--gsp-mono);color:var(--gsp-text);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsp-echo-x{border:0;background:transparent;color:var(--gsp-text3);cursor:pointer;font-size:12px;padding:0 2px}
.gsp-gwrap{display:flex;flex-direction:column;min-height:0;flex:1}
.gsp-gtoolbar{display:flex;gap:4px;align-items:center;padding:8px 8px 4px;flex-wrap:wrap;flex:none;border-bottom:1px solid var(--gsp-border)}
.gsp-searchbox{position:relative;display:flex;align-items:center;flex:1;min-width:96px}
.gsp-searchbox>.gsp-icon{position:absolute;left:8px;color:var(--gsp-text3)}
.gsp-gsearch{width:100%;min-width:0;font:inherit;font-size:12px;background:var(--gsp-surface);border:1px solid var(--gsp-border);border-radius:var(--gsp-radius-control);padding:4px 8px 4px 28px;color:var(--gsp-text)}
.gsp-gsearch:focus{outline:none;border-color:var(--gsp-accent)}
.gsp-gsel{font:inherit;font-size:12px;background:var(--gsp-surface);border:1px solid var(--gsp-border);border-radius:var(--gsp-radius-control);padding:4px;color:var(--gsp-text);max-width:120px}
.gsp-heat{display:flex;align-items:flex-end;gap:2px;height:24px;padding:4px 8px 4px;border-bottom:1px dashed var(--gsp-border);flex:none;overflow:hidden}
.gsp-heat-bar{flex:1;min-width:2px;max-width:9px;border-radius:2px 2px 0 0;background:var(--gsp-accent);opacity:.4}
.gsp-heat-bar.gsp-hot{opacity:.95}
.gsp-heat-meta{font-size:11px;color:var(--gsp-text3);white-space:nowrap;padding-left:4px;line-height:1.3}
.gsp-gbody{position:relative;padding:8px 8px 12px 4px;overflow:auto;flex:1;min-height:0}
.gsp-gsvg{position:absolute;left:4px;top:8px;pointer-events:none;overflow:visible}
.gsp-gcards{position:relative}
.gsp-slot{height:52px;display:flex;align-items:center;min-width:0}
.gsp-save{border:1px solid var(--gsp-border);border-radius:10px;background:var(--gsp-surface);padding:4px 8px;display:flex;flex-direction:column;gap:4px;cursor:pointer;position:relative;overflow:hidden;width:100%;height:46px;justify-content:center;transition:border-color .12s ease}
.gsp-save:hover{background:var(--gsp-elevated);border-color:var(--gsp-border2)}
.gsp-save.gsp-wip{border-style:dashed;background:var(--gsp-bg)}
.gsp-save.gsp-head{border-color:var(--gsp-accent)}
.gsp-save.gsp-on{border-color:var(--gsp-accent);background:var(--gsp-elevated)}
.gsp-save.gsp-focus{animation:gsp-pulse .9s ease-out 2}
.gsp-save.gsp-anim{animation:gsp-pop .18s ease-out}
.gsp-save-top{display:flex;align-items:center;gap:4px;min-width:0}
.gsp-save-num{font-family:var(--gsp-mono);font-size:11px;color:var(--gsp-text3);flex:none}
.gsp-save-sub{font-size:12.5px;font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--gsp-text)}
.gsp-save-meta{display:flex;align-items:center;gap:4px;font-size:11px;color:var(--gsp-text3);min-width:0}
.gsp-mini{display:flex;height:3px;border-radius:2px;overflow:hidden;background:var(--gsp-elevated);flex:1;min-width:24px;max-width:70px;flex:none}
.gsp-mini-a{background:var(--gsp-add)}
.gsp-mini-d{background:var(--gsp-del)}
.gsp-pill{display:inline-flex;align-items:center;gap:4px;font-size:11px;line-height:16px;padding:0 8px;border-radius:var(--gsp-radius-pill);color:var(--gsp-text2);white-space:nowrap;flex:none;background:color-mix(in srgb, currentColor 12%, transparent)}
.gsp-pill.gsp-branch{color:var(--gsp-accent)}
.gsp-pill.gsp-tag{color:var(--gsp-warn)}
.gsp-gapchip{font-size:11px;color:var(--gsp-text3);padding:1px 4px;border-left:2px dashed var(--gsp-border2);margin:0 0 2px 2px}
.gsp-drawer{border:1px solid var(--gsp-border);border-radius:var(--gsp-radius-card);background:var(--gsp-surface);padding:12px;margin:8px 0;flex:none}
.gsp-drawer-h{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;color:var(--gsp-text);margin-bottom:4px}
.gsp-drawer-actions{display:flex;flex-wrap:wrap;gap:4px;margin-top:8px}
.gsp-load-actions{display:flex;flex-wrap:wrap;gap:4px;flex-basis:100%;min-width:0}
.gsp-load-actions .gsp-note{flex-basis:100%}
.gsp-dact{display:flex;flex-direction:column;align-items:flex-start;line-height:1.3;text-align:left;padding:4px 8px}
.gsp-dact small{font-size:10px;color:var(--gsp-text3);font-weight:400}
.gsp-drawer-files{max-height:180px;overflow:auto;margin-top:8px}
.gsp-cmpbar{display:flex;gap:8px;align-items:center;padding:8px;background:var(--gsp-elevated);border-radius:10px;margin:8px 0;font-size:12px;color:var(--gsp-text2);flex-wrap:wrap}
.gsp-tagbox{display:flex;gap:8px;align-items:center;padding:4px 0;flex-wrap:wrap}
.gsp-cats{display:flex;gap:4px;align-items:center;flex-wrap:wrap;margin:4px 0}
.gsp-cat{cursor:pointer}
.gsp-cat:hover{border-color:var(--gsp-accent);color:var(--gsp-accent)}
.gsp-cat.gsp-on{border-color:var(--gsp-accent);color:var(--gsp-accent);background:var(--gsp-elevated)}
@keyframes gsp-pop{0%{opacity:0;transform:translateY(-4px) scale(.985)}100%{opacity:1;transform:none}}
@keyframes gsp-pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb, var(--gsp-accent) 30%, transparent)}100%{box-shadow:0 0 0 8px transparent}}
@keyframes gsp-breathe{0%,100%{opacity:.35}50%{opacity:1}}
.gsp-wip-ring{animation:gsp-breathe 2.6s ease-in-out infinite}
.gsp-shield{animation:none}
/* 存档与 WIP 动效按产品要求始终播放，不跟随系统“减少动态效果”。 */
`

    // 存档分类前缀（轻量、可取消：再点一次就去掉前缀）
    const SAVE_CATS = [
      { emoji: '✨', key: 'graph.cat.feature' },
      { emoji: '🐛', key: 'graph.cat.fix' },
      { emoji: '🧪', key: 'graph.cat.exp' },
      { emoji: '🧹', key: 'graph.cat.chore' },
    ]
    const CAT_PREFIX_RE = /^(?:✨|🐛|🧪|🧹)\s*/

    // 提交规范选项（前 4 项为预设，最后 1 项为自定义）
    const COMMIT_STYLE_LIST = [
      { id: 'zh-summary', labelKey: 'style.opt.zh-summary', exKey: 'style.ex.zh-summary' },
      { id: 'conventional-en', labelKey: 'style.opt.conventional-en', exKey: 'style.ex.conventional-en' },
      { id: 'conventional-zh', labelKey: 'style.opt.conventional-zh', exKey: 'style.ex.conventional-zh' },
      { id: 'gitmoji', labelKey: 'style.opt.gitmoji', exKey: 'style.ex.gitmoji' },
      { id: 'custom', labelKey: 'style.opt.custom', exKey: 'style.ex.custom' },
    ]
    function styleMetaOf(id) {
      return COMMIT_STYLE_LIST.find(x => x.id === id) || COMMIT_STYLE_LIST[0]
    }
    function styleBadgeLabel(t, style, custom) {
      const meta = styleMetaOf(style)
      const base = fmt(t, meta.labelKey)
      if (meta.id === 'custom' && custom) {
        const short = String(custom).trim()
        return base + ' · ' + (short.length > 14 ? short.slice(0, 14) + '…' : short)
      }
      return base
    }

    // ── 版本树纯函数（无副作用，便于单测）────────────────────────────────────────
    const ROW_H = 52
    const LANE_W = 16
    const LANE_COLORS = [
      'var(--gsp-accent)', 'var(--gsp-teal)', 'var(--gsp-warn)', 'var(--gsp-success)',
      'var(--gsp-danger)', 'color-mix(in srgb, var(--gsp-accent) 50%, var(--gsp-teal))',
      'color-mix(in srgb, var(--gsp-warn) 50%, var(--gsp-danger))', 'var(--gsp-text2)',
    ]

    /** 泳道颜色：只用图形语义色，浅深背景都可读；索引天然回绕。*/
    function laneColor(index) {
      const n = LANE_COLORS.length
      const i = ((Number(index) || 0) % n + n) % n
      return LANE_COLORS[i]
    }

    /** 兼容后端 heatBuckets 返回的纯数字数组与单测的 {date,count} 对象数组。*/
    function heatCountOf(d) {
      if (typeof d === 'number') return Number.isFinite(d) ? d : 0
      return d && typeof d.count === 'number' ? d.count : 0
    }

    /** 把提交热力值映射成 1..maxH 的柱高（0 也给 2px，看起来像一条基线）。*/
    function heatScale(heat, maxH) {
      const h = maxH || 16
      const counts = (heat || []).map(heatCountOf)
      const max = counts.reduce((a, b) => Math.max(a, b), 0)
      return counts.map(c => (max <= 0 ? 2 : Math.max(2, Math.round((c / max) * h))))
    }

    /** 兼容 host 路由返回外层 { ok, cwd, graph: { commits, graph: { rows }, heat, tags } }
     *  与测试直接传入的扁平 { commits, graph: { rows }, heat, tags } 两种形态。*/
    function unwrapGraphPayload(out) {
      if (!out || typeof out !== 'object') return null
      if (out.graph && typeof out.graph === 'object' && Array.isArray(out.graph.commits)) {
        return out.graph
      }
      return out
    }

    /** 从某颗存档沿父链能走到的全部存档（用于"仅当前分支"过滤）。*/
    function reachableCommits(commits, tipHash) {
      const byHash = new Map()
      for (const c of commits || []) byHash.set(c.hash, c)
      const seen = new Set()
      const stack = tipHash && byHash.has(tipHash) ? [tipHash] : []
      while (stack.length) {
        const h = stack.pop()
        if (seen.has(h)) continue
        seen.add(h)
        const c = byHash.get(h)
        if (!c) continue
        for (const p of c.parents || []) if (byHash.has(p)) stack.push(p)
      }
      return seen
    }

    /**
     * 折叠线性段：只保留"有意义的节点"（WIP / HEAD / 合并点 / 带 refs / 合并的父），
     * 其余连续提交收进一个小标记，交给卡片显示"已收起 N 颗"。
     */
    function collapseRuns(rows, opts) {
      const list = rows || []
      if (list.length < 3) return { rows: list.map(r => ({ ...r })), hidden: 0 }
      const force = !!(opts && opts.force)
      if (!force) return { rows: list.map(r => ({ ...r })), hidden: 0 }
      const keep = new Set()
      list.forEach((r, i) => {
        const hasRefs = !!(r.refs && r.refs.length)
        if (r.kind === 'wip' || r.isHead || r.isMerge || hasRefs) keep.add(i)
        if ((r.parents || []).length > 1) keep.add(i + 1)
        if (i === 0) keep.add(0)
      })
      if (!keep.size) { keep.add(0); keep.add(list.length - 1) }
      keep.add(list.length - 1)
      const out = []
      let pending = 0
      list.forEach((r, i) => {
        if (keep.has(i)) {
          out.push(pending > 0 ? { ...r, gap: pending } : { ...r })
          pending = 0
        } else {
          pending += 1
        }
      })
      if (pending > 0 && out.length) out[out.length - 1] = { ...out[out.length - 1], tail: pending }
      return { rows: out, hidden: list.length - out.length }
    }

    function lanePath(x1, y1, x2, y2) {
      if (x1 === x2) return 'M' + x1 + ' ' + y1 + 'L' + x2 + ' ' + y2
      const my = (y1 + y2) / 2
      return 'M' + x1 + ' ' + y1 + 'C' + x1 + ' ' + my + ' ' + x2 + ' ' + my + ' ' + x2 + ' ' + y2
    }

    /**
     * 可见行布局：过滤/折叠后重新分配 y 坐标，并只画"两端都可见"的连线。
     * 返回 { rows(带 y/cy), edges(带 path), width, height, laneCount }。
     */
    function visibleLayout(rows, opts) {
      const rowH = (opts && opts.rowHeight) || ROW_H
      const laneW = (opts && opts.laneWidth) || LANE_W
      const list = rows || []
      const placed = new Map()
      const out = []
      list.forEach((r, i) => {
        const y = i * rowH
        const node = { ...r, y, cy: y + rowH / 2 }
        placed.set(r.hash, node)
        out.push(node)
      })
      const edges = []
      for (const r of out) {
        for (const p of r.parents || []) {
          const to = placed.get(p)
          if (!to) continue
          const kind = r.kind === 'wip' ? 'wip' : ((r.parents || []).length > 1 ? 'merge' : 'normal')
          const x1 = r.lane * laneW + laneW / 2
          const x2 = to.lane * laneW + laneW / 2
          edges.push({
            from: r.hash, to: p, kind,
            fromLane: r.lane, toLane: to.lane,
            x1, y1: r.cy, x2, y2: to.cy,
            colorIndex: typeof r.colorIndex === 'number' ? r.colorIndex : r.lane,
            path: lanePath(x1, r.cy, x2, to.cy),
          })
        }
      }
      const laneCount = out.reduce((m, r) => Math.max(m, (Number(r.lane) || 0) + 1), 1)
      return { rows: out, edges, laneCount, width: laneCount * laneW + 8, height: Math.max(out.length * rowH, 1) }
    }

    /**
     * composer 提示条的响应式档位：右侧栏拉宽 → 输入区变窄 → 提示条不能变成竖排。
     * 宽 ≥340 显示增删统计与恢复入口；≥220 缩短摘要；更窄时按钮仅显示图标。
     */
    function bannerLayout(width) {
      const w = Number(width) || 0
      if (w <= 0 || w >= 340) return { tier: 'full', shield: true, short: false, quickLabel: true }
      if (w >= 220) return { tier: 'compact', shield: false, short: true, quickLabel: true }
      return { tier: 'tiny', shield: false, short: true, quickLabel: false }
    }

    // ── leaf components ────────────────────────────────────────────────────────
    const ICON_PATHS = {
      file: 'M4 1.75h5.25l3.25 3.5v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1ZM9 2v3.5h3M5.75 8.5h4.5M5.75 11h3',
      folder: 'M1.75 4a1 1 0 0 1 1-1H6l1.5 1.75h5.75a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1Z',
      history: 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0ZM8 4.5V8l2.5 1.5',
      branch: 'M6 3.25a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0ZM6 12.75a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0ZM13 5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0ZM4.5 4.75v6.5m7-4.75c0 3-4.25 3-7 3',
      cloud: 'M5 12.5H4a3 3 0 0 1-.5-6 4.5 4.5 0 0 1 8.5-1 3.5 3.5 0 0 1 .25 6.95H11M8 13.75v-6m-2.25 2.5L8 7.75l2.25 2.5',
      sync: 'M4.5 13V2.5l-3 3m3-3 3 3M11.5 3v10.5l-3-3m3 3 3-3',
      stash: 'M2 7.5 4.25 3h7.5L14 7.5v5.25H2ZM2 8h3.5l1 2h3l1-2H14',
      recovery: 'M2.25 6a6 6 0 1 1 .25 4.5M2 2.5v4h4M8.5 5v3.25l2 1.25',
      settings: 'M6.8 1.75h2.4l.4 1.65 1.1.65 1.65-.5 1.2 2.1-1.25 1.15v1.4l1.25 1.15-1.2 2.1-1.65-.5-1.1.65-.4 1.65H6.8l-.4-1.65-1.1-.65-1.65.5-1.2-2.1L3.7 8.2V6.8L2.45 5.65l1.2-2.1 1.65.5 1.1-.65ZM10 7.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
      undo: 'm5.75 2.75-3.5 3.5 3.5 3.5M2.5 6.25h6.75a4 4 0 0 1 0 8h-2',
      sparkles: 'm6.5 3 1.25 3.75L11.5 8l-3.75 1.25L6.5 13 5.25 9.25 1.5 8l3.75-1.25ZM12.5 1.5v4m-2-2h4',
      chevron: 'm6 3.5 4.5 4.5L6 12.5',
      arrow: 'M2.5 8h11m-4-4 4 4-4 4',
      search: 'M11.25 6.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM10 10l3.75 3.75',
      refresh: 'M13.5 6a5.75 5.75 0 0 0-10-2M13.5 2.5v3.75H9.75M2.5 10a5.75 5.75 0 0 0 10 2M2.5 13.5V9.75h3.75',
      plus: 'M3.5 8h9M8 3.5v9',
      minus: 'M3.5 8h9',
      diff: 'M3 2h10v12H3ZM5.75 5.5h4.5M8 3.75v3.5M5.75 10.5h4.5',
      save: 'M2.5 2.25h8.25l2.75 2.5v9H2.5ZM5 2.5V6h5V2.5M5.25 13.5v-5h5.5v5',
      terminal: 'm2.5 4 4 4-4 4M8.5 12H14',
      check: 'm2.75 8 3.5 3.5 7-7',
      close: 'm4 4 8 8m0-8-8 8',
      shield: 'M8 1.5 2.5 3.75v3.5c0 3.5 2.25 6 5.5 7.25 3.25-1.25 5.5-3.75 5.5-7.25v-3.5Z',
    }

    function GspIcon({ name, size = 16, direction, className = '', label, style, children }) {
      return h('svg', {
        className: 'gsp-icon gsp-icon-' + name + (className ? ' ' + className : ''),
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        'data-direction': direction, focusable: false, style,
        role: label ? 'img' : undefined, 'aria-label': label, 'aria-hidden': label ? undefined : true,
      }, h('path', { d: ICON_PATHS[name] }), label ? h('title', null, label) : null, children)
    }

    function StatusBadge({ state, t, gitMode }) {
      if (!state || state === 'clean') return null
      const label = gitMode ? state : fmt(t, 'status.' + state)
      return h('span', {
        className: 'gsp-badge',
        style: { '--gsp-tone': STATE_COLOR[state] || 'var(--gsp-text2)' },
      }, label)
    }

    const MODE_STORAGE_KEY = 'dsh-git-save-point:mode'

    function normalizeMode(mode) {
      return mode === 'git' ? 'git' : 'plain'
    }

    // 全局默认模式只由「保护设置」页写入；其它页面只改内存里的 pageModeOverride，
    // 这样切换 Tab/子页时不会把临时选择带进下一次打开的面板。
    let memoryUiMode = 'plain'
    function readModePreference(storage) {
      try {
        const box = storage || (typeof window !== 'undefined' ? window.localStorage : null)
        if (box) {
          const val = box.getItem(MODE_STORAGE_KEY)
          if (val === 'git' || val === 'plain') return val
        }
      } catch {
        /* sandboxed iframe without localStorage */
      }
      return memoryUiMode
    }

    function saveModePreference(mode, storage) {
      const next = normalizeMode(mode)
      memoryUiMode = next
      try {
        const box = storage || (typeof window !== 'undefined' ? window.localStorage : null)
        if (box) box.setItem(MODE_STORAGE_KEY, next)
      } catch {
        // 隐私模式 / 沙箱里 localStorage 不可用时保留当前会话的内存态并同步给后端
      }
      if (typeof onModeChange === 'function') {
        try { onModeChange(next) } catch { /* best effort */ }
      }
    }

    function resolveMode(state) {
      const cur = state || {}
      return normalizeMode(cur.pageModeOverride || cur.globalMode)
    }

    function pickMode(state, mode, isGlobal) {
      const next = normalizeMode(mode)
      if (isGlobal) return { globalMode: next, pageModeOverride: null }
      return { globalMode: normalizeMode((state || {}).globalMode), pageModeOverride: next }
    }

    function resetPageMode(state) {
      if (!state || state.pageModeOverride == null) return state
      return { globalMode: state.globalMode, pageModeOverride: null }
    }

    function ModeSwitch({ mode, onMode, t, hint }) {
      const plainHint = fmt(t, 'mode.plainHint')
      const gitHint = fmt(t, 'mode.gitHint')
      return h('div', { className: 'gsp-mode', title: hint || (mode === 'plain' ? plainHint : gitHint) },
        h('button', {
          className: 'gsp-mode-btn' + (mode === 'plain' ? ' gsp-on' : ''),
          title: (hint ? hint + ' · ' : '') + plainHint, 'aria-label': fmt(t, 'mode.plain'), 'aria-pressed': mode === 'plain',
          onClick: () => onMode('plain'),
        }, fmt(t, 'bench.plain')),
        h('button', {
          className: 'gsp-mode-btn' + (mode === 'git' ? ' gsp-on' : ''),
          title: (hint ? hint + ' · ' : '') + gitHint, 'aria-label': fmt(t, 'mode.git'), 'aria-pressed': mode === 'git',
          onClick: () => onMode('git'),
        }, 'Git'))
    }

    function pathLabel(file) {
      return file.renameFrom ? file.renameFrom + ' → ' + file.path : file.path
    }

    function TreeRow({ node, depth, expanded, lazy, onToggleDir, onOpenFile, t, gitMode, picked, onPick }) {
      const pad = { paddingLeft: (4 + depth * 16) + 'px' }
      const adds = node.stats && node.stats.adds
      const dels = node.stats && node.stats.dels
      if (node.type === 'dir') {
        const isOpen = expanded.has(node.path)
        const lazyState = node.collapsed && isOpen && lazy.get(node.path)
        const rowChildren = [
          h(GspIcon, { key: 'c', name: node.collapsed ? 'folder' : 'chevron',
            className: 'gsp-tree-caret', direction: !node.collapsed && isOpen ? 'down' : undefined }),
          h('span', { className: 'gsp-tree-name', key: 'n' }, node.name + (node.collapsed && node.fileCount ? ' (' + node.fileCount + ')' : '')),
        ]
        if (node.state && node.state !== 'clean' && node.state !== 'ignored') {
          rowChildren.push(h(StatusBadge, { key: 'b', state: node.state, t, gitMode }))
        }
        if (node.ignored) rowChildren.push(h(StatusBadge, { key: 'i', state: 'ignored', t, gitMode }))
        if (Number.isFinite(adds) && adds > 0) rowChildren.push(h('span', { className: 'gsp-stat gsp-add', key: 'a' }, '+' + adds))
        if (Number.isFinite(dels) && dels > 0) rowChildren.push(h('span', { className: 'gsp-stat gsp-del', key: 'd' }, '-' + dels))
        return h('div', null,
          h('button', {
            type: 'button', 'aria-expanded': isOpen, className: 'gsp-tree-row gsp-click',
            style: pad,
            onClick: () => onToggleDir(node),
          }, rowChildren),
          lazyState?.loading && !lazyState.children
            ? h('div', { className: 'gsp-tree-row gsp-dim', style: { paddingLeft: (20 + depth * 16) + 'px' } }, fmt(t, 'tree.loading'))
            : lazyState?.error ? h('div', { className: 'gsp-err', role: 'alert' }, lazyState.error) : null)
      }
      const rowChildren = [
        h('input', {
          key: 'k',
          type: 'checkbox',
          className: 'gsp-check', 'aria-label': node.path,
          checked: !!(picked && picked.has(node.path)),
          onClick: e => e.stopPropagation(),
          onChange: () => onPick && onPick(node.path),
        }),
        h(GspIcon, { key: 'c', name: 'file', className: 'gsp-tree-caret' }),
        h('button', {
          key: 'n', type: 'button', onClick: e => { e.stopPropagation(); onOpenFile(node) },
          className: 'gsp-tree-name' + (node.state === 'clean' || node.ignored ? ' gsp-dim' : ''), title: pathLabel(node),
        }, node.name, node.renameFrom ? h('span', null, ' ← ', node.renameFrom) : null),
      ]
      if (node.state !== 'clean') {
        const stage = node.staged ? (node.unstaged ? 'status.partialTag' : 'status.stagedTag')
          : (node.unstaged || node.untracked) ? 'status.unstagedTag' : null
        rowChildren.push(h('span', { key: 'b', className: 'gsp-tree-status' },
          h(StatusBadge, { state: node.state, t, gitMode }),
          stage ? h('span', { className: node.staged ? 'gsp-ok' : undefined }, fmt(t, stage)) : null))
      }
      if (Number.isFinite(adds) && adds > 0) rowChildren.push(h('span', { className: 'gsp-stat gsp-add', key: 'a' }, '+' + adds))
      if (Number.isFinite(dels) && dels > 0) rowChildren.push(h('span', { className: 'gsp-stat gsp-del', key: 'd' }, '-' + dels))
      return h('div', {
        className: 'gsp-tree-row gsp-click',
        style: pad,
        onClick: () => onOpenFile(node),
      }, rowChildren)
    }

    function renderTreeChildren(node, depth, ctx2) {
      const out = []
      const { expanded, lazy } = ctx2
      const isOpen = expanded.has(node.path)
      // 懒加载结果优先于 buildTree 的折叠 children
      const lazyState = node.collapsed && lazy.get(node.path)
      if (isOpen) {
        if (lazyState && lazyState.children) {
          for (const c of lazyState.children) out.push(renderTreeNode(c, depth + 1, ctx2))
          const updating = lazyState.loading || lazyState.revision !== ctx2.revision
          return h('div', { 'aria-busy': !!updating },
            updating ? h('div', { className: 'gsp-refreshing', role: 'status' }, fmt(ctx2.t, 'dir.loading')) : null,
            h('div', null, out))
        } else if (node.collapsed && !lazyState?.loading) {
          out.push(h('button', {
            className: 'gsp-dots',
            style: { paddingLeft: (20 + depth * 16) + 'px' },
            onClick: () => ctx2.onReloadDir(node),
          }, fmt(ctx2.t, lazyState?.error ? 'common.retry' : 'tree.more')))
        } else {
          for (const c of node.children || []) out.push(renderTreeNode(c, depth + 1, ctx2))
        }
      }
      return out
    }

    function renderTreeNode(node, depth, ctx2) {
      return h('div', { key: (node.type === 'dir' ? 'd:' : 'f:') + node.path },
        h(TreeRow, { node, depth, ...ctx2 }),
        node.type === 'dir' ? renderTreeChildren(node, depth, ctx2) : null)
    }

    // ── diff view ──────────────────────────────────────────────────────────────
    function DiffLines({ hunks }) {
      const out = []
      for (const hk of hunks || []) {
        if (hk.header) {
          out.push(h('div', { className: 'gsp-hunk-h', key: 'h' + hk.oldStart + '-' + hk.newStart }, hk.header))
        }
        const parents = hk.combined ? [...hk.parentStarts] : [hk.oldStart]
        let newNo = hk.newStart
        for (const ln of hk.lines || []) {
          // 联合差异每个父版本各占一列。删除行只推进标有 '-' 的父版本。
          const prefix = ln.slice(0, parents.length)
          const removed = prefix.includes('-')
          const note = ln.startsWith('\\')
          const cls = isConflictLine(ln) ? 'gsp-conflict' : removed ? 'gsp-del' : prefix.includes('+') ? 'gsp-add' : ''
          const oldCols = parents.map((_, i) => {
            const present = !note && (removed ? prefix[i] === '-' : prefix[i] !== '+')
            return h('span', { className: 'gsp-dl-no', key: i }, present ? String(parents[i]++) : '')
          })
          const newCol = note || removed ? '' : String(newNo++)
          out.push(h('div', { className: 'gsp-dl ' + cls, key: out.length },
            ...oldCols,
            h('span', { className: 'gsp-dl-no' }, newCol),
            h('span', { className: 'gsp-dl-c' }, ln)))
        }
      }
      return h('div', { className: 'gsp-diff' }, out)
    }

    function choiceLabel(t, gitMode, rebasing, choice) {
      if (rebasing && choice === 'ours') return fmt(t, 'conflict.keepUpstream')
      if (rebasing && choice === 'theirs') return fmt(t, 'conflict.keepLocal')
      return tl(t, gitMode, 'diff.choice.' + choice)
    }

    function conflictPayload(proposal, path, decisions) {
      return { id: proposal.id, path, ...(proposal.version ? { version: proposal.version } : {}), decisions }
    }

    function conflictStatus(t, out) {
      let text
      if (missingReceipt(out)) text = fmt(t, 'busy.network')
      else if (out.staged) text = fmt(t, 'conflict.staged')
      else if (out.error === 'index-locked') text = fmt(t, out.retryToken ? 'conflict.retryLocked' : 'conflict.locked')
      else if (out.error === 'changed' && out.written) text = fmt(t, 'conflict.retryChanged')
      else if (out.written && out.remaining > 0) {
        text = fmt(t, 'conflict.progress', { n: out.rounds || out.applied?.length || 1, remaining: out.remaining })
      } else if (out.written || out.retryToken) text = fmt(t, 'conflict.stageFailed')
      else if (['changed', 'stale-proposal'].includes(out.error)) text = fmt(t, 'conflict.stale')
      else text = out.message || out.error?.message || fmt(t, 'result.failed')
      if (out.stageError) text += ' ' + focusErrorLines(out.stageError, 1000)
      if (out.backupPath) text += ' ' + fmt(t, 'conflict.backup', { path: out.backupPath })
      return text
    }

    function DiffView({ diff, path, onBack, t, gitMode, mode, onDiffMode, canStage, api2, onMutated, proposal, onAgentTask, onApplyConflict, conflictData, onAskContext, branch, revision, updating }) {
      const [conf, setConf] = useState(conflictData || null)
      const [busy, setBusy] = useState(false)
      const [result, setResult] = useState(null)
      const loading = useRef(0)
      const unclosed = conf?.blocks?.find(b => b.unclosed)
      const disabled = busy || Boolean(unclosed)
      const rebasing = conf?.rebasing
      const decisions = Array.isArray(proposal?.decisions) ? proposal.decisions : []
      const valid = conf && conf.version === proposal?.version && decisions.every(d => {
        const block = conf.blocks?.[d.blockId]
        return block && block.id === d.blockId && (block.blockKey === d.blockKey || (unclosed && !conf.version))
      })
      const aiDecisions = valid ? decisions : []
      const aiByBlock = new Map(aiDecisions.map(d => [d.blockId, d]))

      // 冲突信息按「文件 + 模式」重新拉取：切到 staged 就只看暂存区内容。
      const loadConf = useCallback(async () => {
        const request = ++loading.current
        if (!api2 || !path || mode === 'staged') { setConf(null); return }
        const out = await api2('conflicts', { path }).catch(requestFailure)
        if (request === loading.current) setConf(out?.ok ? out : null)
      }, [api2, path, mode])
      useEffect(() => {
        loadConf()
        return () => { loading.current++ }
      }, [loadConf, proposal?.version, revision])

      async function resolve(action, args) {
        if (disabled) return
        setBusy(true)
        setResult(null)
        try {
          const out = action === 'applyConflictProposal' && onApplyConflict
            ? await onApplyConflict(args)
            : await api2(action, args)
          setResult(out)
          onMutated?.(out)
          await loadConf()
          return out
        } finally {
          setBusy(false)
        }
      }
      const pick = (blockId, choice) => resolve('resolveConflict', { path, version: conf.version, blockId, choice })
      const resolveAll = choice => resolve('resolveAllConflicts', { path, version: conf.version, choice })
      const applyAI = selected => resolve('applyConflictProposal', conflictPayload(proposal, path, selected))

      const side = (block, key, label) => {
        const refs = [...new Set([conf[key + 'Ref'], block[key + 'Label']].filter(Boolean))]
        const text = block[key + 'Text'] ?? block[key + 'Preview']
        return h('div', { className: 'gsp-cside' },
          h('strong', null, fmt(t, label)),
          gitMode && key !== 'base' ? ' · ' + key : '',
          refs.length ? ' · ' + refs.join(' · ') : '',
          h('pre', { className: 'gsp-cprev' }, text || (block[key + 'Lines'] ? '\n' : fmt(t, 'conflict.emptySide'))))
      }

      const head = [
        h('button', { className: 'gsp-btn', onClick: onBack, key: 'back' }, h(GspIcon, { name: 'arrow', direction: 'left', size: 14 }), fmt(t, 'diff.back')),
        h('span', { className: 'gsp-diff-path', key: 'path' }, path),
      ]
      if (diff && diff.error === 'ignored') {
        return h('div', { className: 'gsp-body' },
          h('div', { className: 'gsp-diff-head' }, head),
          h('div', { className: 'gsp-note' }, fmt(t, 'diff.ignored')))
      }
      if (canStage) {
        head.push(h('div', { className: 'gsp-toggleset', key: 'modes' },
          h('button', {
            className: 'gsp-viewbtn' + (mode !== 'staged' ? ' gsp-on' : ''),
            onClick: () => onDiffMode('worktree'),
          }, fmt(t, 'diff.worktreeMode')),
          h('button', {
            className: 'gsp-viewbtn' + (mode === 'staged' ? ' gsp-on' : ''),
            onClick: () => onDiffMode('staged'),
          }, fmt(t, 'diff.stagedMode'))))
      }
      if (!diff) return h('div', { className: 'gsp-body' }, h('div', { className: 'gsp-diff-head' }, head), h('div', { className: 'gsp-loading' }, fmt(t, 'common.loading')))

      const view = normalizeNewFileDiff(diff)
      const notes = []
      if (view.renameFrom) notes.push(h('div', { className: 'gsp-note gsp-rename', key: 'rename' }, pathLabel(view)))
      if (view.binary) notes.push(h('div', { className: 'gsp-note', key: 'bin' }, fmt(t, 'diff.binary')))
      if (view.truncated) notes.push(h('div', { className: 'gsp-note', key: 'trunc' }, fmt(t, 'diff.truncated')))
      if (view.mode === 'new' && !view.binary) {
        notes.push(h('div', { className: 'gsp-note', key: 'new' }, fmt(t, 'diff.newFile')))
        if (view.lineCount) notes.push(h('div', { className: 'gsp-note', key: 'newn' }, fmt(t, 'diff.newFileTitle', { n: view.lineCount })))
      }
      if (view.error === 'parse') {
        notes.push(h('div', { className: 'gsp-err', key: 'parse' }, fmt(t, 'diff.parseError'),
          view.text ? h('pre', { className: 'gsp-cprev' }, view.text) : null))
      } else if (view.error && view.plain && !(view.error === 'git' && (result?.stageError || conf?.retryToken))) {
        notes.push(h('div', { className: 'gsp-err', key: 'err' }, view.plain))
      }

      const conflictCard = mode !== 'staged' && !view.binary && conf?.count > 0 ? h('div', { className: 'gsp-conflict-card' },
        unclosed
          ? h('div', { className: 'gsp-err', role: 'alert' }, fmt(t, 'conflict.unclosed', { n: unclosed.startLine }))
          : h('div', { className: 'gsp-cblock-head', style: { fontWeight: 600 } }, fmt(t, 'conflict.resolveTitle', { n: conf.count })),
        decisions.length && !valid ? h('div', { className: 'gsp-note' }, fmt(t, 'conflict.stale')) : null,
        conf.blocks.map(b => h('div', { className: 'gsp-cblock', key: 'cb' + b.id },
          h('div', { className: 'gsp-cblock-head' },
            fmt(t, 'conflict.block', { n: (b.id || 0) + 1 }) + ' · L' + b.startLine + '–' + b.endLine),
          side(b, 'ours', rebasing ? 'conflict.upstream' : 'conflict.oursLabel'),
          b.kind === 'diff3' ? side(b, 'base', 'conflict.baseLabel') : null,
          side(b, 'theirs', rebasing ? 'conflict.local' : 'conflict.theirsLabel'),
          h('div', { className: 'gsp-cbtns' },
            h('button', { className: 'gsp-btn gsp-small', disabled, onClick: () => pick(b.id, 'ours') }, fmt(t, rebasing ? 'conflict.keepUpstream' : 'conflict.keepOurs')),
            h('button', { className: 'gsp-btn gsp-small', disabled, onClick: () => pick(b.id, 'theirs') }, fmt(t, rebasing ? 'conflict.keepLocal' : 'conflict.keepTheirs')),
            h('button', { className: 'gsp-btn gsp-small', disabled, onClick: () => pick(b.id, 'both') }, fmt(t, 'conflict.keepBoth'))),
          (() => {
            const d = aiByBlock.get(b.id)
            if (!d) return null
            return h('div', { className: 'gsp-cai' },
              h('span', { className: 'gsp-ai-badge' }, h(GspIcon, { name: 'sparkles', size: 14 }), fmt(t, 'diff.aiRecommend', { choice: choiceLabel(t, gitMode, rebasing, d.choice) })),
              d.reason ? h('div', { className: 'gsp-ai-reason' }, fmt(t, 'diff.aiReason', { text: d.reason })) : null,
              d.choice === 'custom'
                ? h('div', null,
                  h('div', { className: 'gsp-ai-reason' }, fmt(t, 'diff.aiCustom')),
                  h('div', { className: 'gsp-ai-custom' }, d.customText || ''))
                : null,
              h('div', { className: 'gsp-cai-actions' },
                h('button', {
                  className: 'gsp-btn gsp-small gsp-tone-ai', disabled,
                  onClick: () => applyAI([d]),
                }, h(GspIcon, { name: 'check', size: 14 }), fmt(t, 'diff.aiAccept'))))
          })())),
        h('div', { className: 'gsp-cbtns' },
          h('button', { className: 'gsp-btn gsp-small', disabled, onClick: () => resolveAll('ours') }, fmt(t, rebasing ? 'conflict.keepAllUpstream' : 'conflict.keepAllOurs')),
          h('button', { className: 'gsp-btn gsp-small', disabled, onClick: () => resolveAll('theirs') }, fmt(t, rebasing ? 'conflict.keepAllLocal' : 'conflict.keepAllTheirs')),
          h('button', {
            className: 'gsp-btn gsp-small gsp-tone-ai', disabled,
            onClick: () => onAgentTask && onAgentTask('smartConflict', { path }),
          }, h(GspIcon, { name: 'sparkles', size: 14 }), tl(t, gitMode, 'diff.aiSuggest')),
          proposal && aiDecisions.length > 0
            ? h('button', {
              className: 'gsp-btn gsp-small gsp-tone-ai', disabled,
              onClick: () => applyAI(aiDecisions),
            }, h(GspIcon, { name: 'check', size: 14 }), fmt(t, 'diff.aiAcceptAll'))
            : null,
          h(DiagnoseButton, {
            t, api2, className: 'gsp-btn gsp-small gsp-go',
            label: fmt(t, 'conflict.aiDoctor'),
            payload: { kind: 'conflict', path, rebasing, count: conf.count, text: conf.text || '' },
          }))) : null

      const hunks = view.hunks || []
      if (hunks.some(hk => hk.combined)) notes.push(h('div', { className: 'gsp-note', key: 'combined' }, fmt(t, 'diff.combined')))
      if (!view.error && !view.binary && !view.renameFrom && !conflictCard && hunks.length === 0) {
        notes.push(h('div', { className: 'gsp-note', key: 'empty' }, fmt(t, 'diff.empty')))
      }
      const retryToken = mode !== 'staged' && conf?.retryToken
      return h('div', { className: 'gsp-body' },
        h('div', { className: 'gsp-diff-head' }, head),
        result || retryToken ? h('div', {
          role: result?.ok ? 'status' : 'alert', className: result?.ok ? 'gsp-note' : 'gsp-err', style: { overflowWrap: 'anywhere' },
        }, result ? conflictStatus(t, result) : fmt(t, 'conflict.stageFailed'),
        retryToken ? h('button', {
          className: 'gsp-btn gsp-small', disabled, onClick: () => resolve('retryConflictStage', { path, retryToken }),
        }, tl(t, gitMode, 'conflict.retry')) : null) : null,
        updating ? h('div', { className: 'gsp-refreshing', role: 'status' }, fmt(t, 'snapshot.updating')) : null,
        h('div', { 'aria-busy': !!updating }, conflictCard, notes,
          view.binary || hunks.length === 0 ? null : h(DiffLines, { hunks })),
        h(ContextualAiBar, {
          t, gitMode, view: 'diff', branch, onAsk: onAskContext,
        }))
    }

    // ── 版本树：守卫盾牌 ───────────────────────────────────────────────────────
    function Shield({ snap, t }) {
      const s = (snap && snap.summary) || {}
      const changed = s.changed || 0
      const conflicts = s.conflicts || 0
      const files = s.files || 0
      let tint = 'var(--gsp-success)'
      let key = 'graph.shield.clean'
      let n = 0
      if (conflicts > 0) { tint = 'var(--gsp-warn)'; key = 'graph.shield.conflict'; n = conflicts }
      else if (files >= 8) { tint = 'var(--gsp-warn)'; key = 'graph.shield.heavy'; n = files }
      else if (changed > 0) { tint = 'var(--gsp-accent)'; key = 'graph.shield.light'; n = changed }
      return h(GspIcon, {
        name: 'shield', className: 'gsp-shield', label: fmt(t, key, { n }), style: { color: tint },
      }, h('path', { d: conflicts ? 'M8 5v3.5m0 2v.15' : 'm5.5 8 1.75 1.75 3.25-3.5' }))
    }

    // ── 版本树：顶部活跃度条 ────────────────────────────────────────────────────
    function HeatStrip({ heat, t, tags, commits }) {
      const list = heat || []
      const hs = heatScale(list, 16)
      const peak = list.reduce((m, d) => Math.max(m, heatCountOf(d)), 0)
      return h('div', { className: 'gsp-heat', title: fmt(t, 'graph.heat') },
        (hs.length ? hs : [2]).map((hgt, i) => {
          const item = list[i]
          const cnt = heatCountOf(item)
          const dateLabel = (item && typeof item === 'object' && item.date) ? item.date : (list.length ? ('-' + (list.length - 1 - i) + 'd') : '')
          return h('span', {
            key: 'h' + i,
            className: 'gsp-heat-bar' + (cnt && cnt === peak && peak > 0 ? ' gsp-hot' : ''),
            style: { height: hgt + 'px' },
            title: (dateLabel ? dateLabel + ' · ' : '') + String(cnt),
          })
        }),
        h('span', { className: 'gsp-heat-meta' },
          fmt(t, 'graph.heat.commits', { n: commits || 0 }) + ' · ' + fmt(t, 'graph.heat.tags', { n: tags || 0 })))
    }

    // ── 版本树：存档槽位卡片 ────────────────────────────────────────────────────
    function saveNumber(row, total) {
      return (total || 0) - (row.index || 0)
    }

    function SaveCard({ row, total, t, gitMode, active, focus, onOpen, onGoFiles, onCompare, comparing, accent }) {
      const isWip = row.kind === 'wip'
      const cls = ['gsp-save']
      if (isWip) cls.push('gsp-wip')
      if (row.isHead) cls.push('gsp-head')
      if (active) cls.push('gsp-on')
      if (focus) cls.push('gsp-focus')
      if (row.gap) cls.push('gsp-anim')
      const refs = Array.isArray(row.refs) ? row.refs : []
      const tags = refs.filter(r => r.type === 'tag')
      const branches = refs.filter(r => r.type === 'branch' || (r.type === 'head' && r.name && r.name !== 'HEAD'))
      const remotes = refs.filter(r => r.type === 'remote')
      const here = refs.some(r => r.type === 'head' || r.head) || row.isHead
      const adds = row.adds || 0
      const dels = row.dels || 0
      const sum = adds + dels
      const title = isWip ? fmt(t, 'graph.wipTitle', { n: row.changed || 0 }) : (row.subject || fmt(t, 'graph.noSubject'))
      return h('div', {
        className: cls.join(' '),
        style: { borderLeftColor: accent || 'transparent' },
        role: 'button',
        tabIndex: 0,
        onClick: () => (isWip ? onGoFiles() : onOpen(row)),
        onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); isWip ? onGoFiles() : onOpen(row) } },
      },
        h('div', { className: 'gsp-save-top' },
          h('span', { className: 'gsp-save-num' },
            isWip ? fmt(t, 'graph.wipNode') : '#' + saveNumber(row, total)),
          h('span', { className: 'gsp-save-sub' }, title),
          here ? h('span', { className: 'gsp-pill gsp-here' }, fmt(t, 'graph.here')) : null,
          row.isMerge ? h('span', { className: 'gsp-pill gsp-merge' }, fmt(t, 'graph.mergeTag')) : null),
        h('div', { className: 'gsp-save-meta' },
          branches.slice(0, 1).map(r => h('span', { className: 'gsp-pill gsp-branch', key: 'b' + r.name }, h(GspIcon, { name: 'branch', size: 12 }), r.name)),
          tags.slice(0, 2).map(r => h('span', { className: 'gsp-pill gsp-tag', key: 't' + r.name }, r.name)),
          remotes.slice(0, 1).map(r => h('span', { className: 'gsp-pill gsp-remote', key: 'r' + r.name }, r.name)),
          isWip
            ? h('span', null, fmt(t, 'graph.wipGo'))
            : [
              sum > 0 ? h('span', { className: 'gsp-mini', key: 'mini' },
                h('span', { className: 'gsp-mini-a', style: { width: Math.max(6, Math.round((adds / sum) * 100)) + '%' } }),
                h('span', { className: 'gsp-mini-d', style: { width: Math.max(6, Math.round((dels / sum) * 100)) + '%' } })) : null,
              sum > 0 ? h('span', { key: 'stat' }, '+' + adds + '/' + '-' + dels) : null,
              h('span', { key: 'time' }, shortDate(row.date)),
            ],
          comparing ? h('button', {
            className: 'gsp-pill gsp-branch', type: 'button', style: { cursor: 'pointer' },
            onClick: e => { e.stopPropagation(); onCompare(row) },
          }, fmt(t, 'graph.drawer.compareTo')) : null))
    }

    // ── 版本树：存档操作抽屉 ────────────────────────────────────────────────────
    function SaveDrawer({
      api2, t, gitMode, row, total, currentSaveNumber, snap, base, onStart, onMutated,
      onSetBase, onCompare, onTag, onClose, onRestored, onAgentTask, onUndoLastSave, onAmendLastSave,
    }) {
      const [files, setFiles] = useState(null)
      const [openFile, setOpenFile] = useState(null)
      const [busyPath, setBusyPath] = useState(null)
      const [restoreErr, setRestoreErr] = useState(null)
      const [tagName, setTagName] = useState('')
      const [tagErr, setTagErr] = useState('')
      const [undoAsk, setUndoAsk] = useState(false)
      const [undoBusy, setUndoBusy] = useState(false)
      const [undoErr, setUndoErr] = useState('')
      const [amendAsk, setAmendAsk] = useState(false)
      const [amendMsg, setAmendMsg] = useState('')
      const [amendScope, setAmendScope] = useState(null)
      const [amendScopeErr, setAmendScopeErr] = useState('')
      const [amendBusy, setAmendBusy] = useState(false)
      const [amendErr, setAmendErr] = useState('')
      const [amendSafety, setAmendSafety] = useState(null)
      const [amendSafetyBusy, setAmendSafetyBusy] = useState(false)
      const [amendSafetyErr, setAmendSafetyErr] = useState('')
      const amendLock = useRef(false)
      const amendPreviewSeq = useRef(0)
      const amendTimer = useRef(null)
      // 抽屉卸载时别让残留的去抖定时器再写状态（真实 React 生效；测试的假 hooks 忽略）。
      useEffect(() => () => {
        if (amendTimer.current) { clearTimeout(amendTimer.current); amendTimer.current = null }
      }, [])
      const hash = row.hash
      // 只对当前分支 HEAD、普通单亲提交开放；其余状态由宿主二次校验兜底。
      const canUndo = !!(
        snap && snap.head && String(snap.head.hash || '').toLowerCase() === String(hash || '').toLowerCase() &&
        snap.branch && !snap.detached &&
        !snap.emptyRepo && (!snap.headState || snap.headState.mode === 'attached') &&
        Array.isArray(row.parents) && row.parents.length === 1
      )
      // 并入允许根提交（没有父提交），因此只要求父提交数 <= 1。
      const canAmend = !!(
        snap && snap.head && String(snap.head.hash || '').toLowerCase() === String(hash || '').toLowerCase() &&
        snap.branch && !snap.detached &&
        !snap.emptyRepo && (!snap.headState || snap.headState.mode === 'attached') &&
        Array.isArray(row.parents) && row.parents.length <= 1
      )
      useEffect(() => {
        let alive = true
        setFiles(null)
        setOpenFile(null)
        setRestoreErr(null)
        api2('commitDetail', { hash }).then(out => {
          if (!alive) return
          setFiles((out && out.detail && out.detail.files) || [])
        })
        return () => { alive = false }
      }, [api2, hash])
      const num = '#' + saveNumber(row, total)
      const restoreOne = async (path) => {
        setBusyPath(path)
        setRestoreErr(null)
        const out = await api2('restoreFile', { hash, path })
        setBusyPath(null)
        if (out && out.ok) {
          const dir = out.restored?.writeback?.directory
          if (dir) setRestoreErr({ path, note: true, message: fmt(t, 'rollback.writeback', { dir }) })
          onRestored && onRestored(path, num)
          onMutated && onMutated()
        } else {
          setRestoreErr({ path, message: out?.message || out?.error?.message || fmt(t, 'agent.restoreFailed') })
        }
      }
      const createTag = async () => {
        setTagErr('')
        const name = String(tagName || '').trim()
        const out = await api2('createTag', { hash, name })
        if (!out || !out.ok) {
          const errCode = (out && out.tag && out.tag.error) || (out && out.result && out.result.error)
          setTagErr(fmt(t, errCode === 'bad-tag' ? 'graph.tag.bad' : 'common.error'))
          return
        }
        setTagName('')
        onMutated && onMutated()
      }
      const runUndo = async () => {
        if (undoBusy || !canUndo || typeof onUndoLastSave !== 'function') return
        setUndoBusy(true)
        setUndoErr('')
        const out = await onUndoLastSave(row)
        setUndoBusy(false)
        if (!out || !out.ok) {
          setUndoErr(undoErrorText(t, out))
          return
        }
        // 成功后旧抽屉会被父级卸载；这里只负责失败提示和防重复点击。
      }
      const loadAmendScope = async (message) => {
        const seq = ++amendPreviewSeq.current
        setAmendScope(null)
        setAmendScopeErr('')
        let out = null
        try {
          out = await api2('amendPreview', {
            repo: (snap && snap.root) || '',
            branch: (snap && snap.branch) || '',
            head: hash,
            message: message || '',
          })
        } catch (e) {
          if (seq === amendPreviewSeq.current) setAmendScopeErr(fmt(t, 'common.error'))
          return
        }
        if (seq !== amendPreviewSeq.current) return
        if (!checkedSave(out)) {
          setAmendScopeErr(out?.plain || out?.message || fmt(t, 'safety.unavailable'))
          return
        }
        setAmendScope(out)
      }
      const openAmend = () => {
        if (!canAmend) return
        if (amendTimer.current) { clearTimeout(amendTimer.current); amendTimer.current = null }
        amendPreviewSeq.current++
        setAmendAsk(true)
        setAmendMsg('')
        setAmendErr('')
        setAmendSafety(null)
        setAmendSafetyErr('')
        loadAmendScope('')
      }
      const closeAmend = () => {
        if (amendBusy) return
        if (amendTimer.current) { clearTimeout(amendTimer.current); amendTimer.current = null }
        amendPreviewSeq.current++
        setAmendAsk(false)
        setAmendErr('')
        setAmendScope(null)
        setAmendScopeErr('')
        setAmendSafety(null)
        setAmendSafetyErr('')
      }
      // 改动说明会影响并入范围（只改说明时文件不必动），因此输入后重新预演。
      const changeAmendMsg = (value) => {
        amendPreviewSeq.current++
        setAmendScope(null)
        setAmendErr('')
        setAmendMsg(value)
        if (amendTimer.current) clearTimeout(amendTimer.current)
        amendTimer.current = setTimeout(() => {
          amendTimer.current = null
          loadAmendScope(value)
        }, 250)
      }
      const runAmend = async (riskConfirmed = false) => {
        amendLock.current = true
        setAmendBusy(true)
        setAmendErr('')
        if (typeof onAmendLastSave !== 'function') {
          setAmendBusy(false)
          amendLock.current = false
          setAmendErr(fmt(t, 'common.error'))
          return
        }
        let out = null
        try {
          out = await onAmendLastSave(row, amendMsg, amendScope.token, riskConfirmed)
        } catch (e) {
          out = { ok: false, error: 'amend-failed', message: e && e.message }
        }
        setAmendBusy(false)
        if (!out || !out.ok) {
          if (out?.committed) {
            setAmendScope(null)
            setAmendScopeErr(committedWarning(t, out))
            return
          }
          amendLock.current = false
          setAmendErr(amendErrorText(t, out))
          return loadAmendScope(amendMsg)
        }
        // 成功后父级会关闭抽屉并提示结果。
      }
      const confirmAmend = async () => {
        if (amendBusy || amendLock.current || !canAmend) return
        if (!amendScope || amendScope.scope === 'nothing') return
        if (!amendScope.safe) {
          setAmendSafety(amendScope)
          return
        }
        return runAmend()
      }
      const forceAmend = () => {
        if (amendLock.current || amendBusy || amendSafetyBusy) return
        if (!amendSafety || amendSafety !== amendScope || !canAmend) return
        setAmendSafety(null)
        setAmendSafetyErr('')
        return runAmend(true)
      }
      const ignoreAmend = async () => {
        if (amendLock.current || amendBusy || amendSafetyBusy || !amendSafety || !canAmend) return
        // 先同步占锁：写 .gitignore 是异步的，等它返回再占锁挡不住同一帧的第二次点击。
        amendLock.current = true
        setAmendSafetyBusy(true)
        setAmendSafetyErr('')
        let out = null
        try {
          out = await api2('ignoreSaveWarnings', {
            token: amendSafety.token, amend: true, repo: snap.root, branch: snap.branch, head: hash, message: amendMsg,
          })
        } catch { out = null }
        setAmendSafetyBusy(false)
        amendLock.current = false
        if (!checkedSave(out)) {
          setAmendSafetyErr(fmt(t, 'safety.failed', {
            msg: (out && (out.message || (out.error && out.error.message))) || fmt(t, 'common.error'),
          }))
          return
        }
        setAmendSafety(null)
        if (onMutated) onMutated()
        return loadAmendScope(amendMsg)
      }
      return h('div', { className: 'gsp-drawer' },
        h('div', { className: 'gsp-drawer-h' },
          h('span', null, num + ' · ' + (row.subject || fmt(t, 'graph.noSubject'))),
          h('span', { style: { flex: 1 } }),
          h('button', { className: 'gsp-btn gsp-ghost gsp-small', onClick: onClose }, fmt(t, 'graph.drawer.close'))),
        h('div', { className: 'gsp-note' }, (row.author || '') + ' · ' + shortDate(row.date) + ' · ' + fmt(t, 'graph.fileCount', { n: row.files || 0 })),

        h('div', { className: 'gsp-drawer-actions' },
          h('button', {
            className: 'gsp-btn gsp-dact gsp-go',
            onClick: () => onStart('branch', { branchName: 'copy-' + (row.short || 'save'), hash }),
          }, tl(t, gitMode, 'graph.drawer.openCopy'), h('small', null, 'git checkout -b copy-' + (row.short || '') + ' ' + (row.short || ''))),
          canUndo ? h('button', {
            className: 'gsp-btn gsp-dact gsp-tone-warn',
            onClick: () => { setUndoAsk(true); setUndoErr('') },
          }, h('span', null, h(GspIcon, { name: 'undo', size: 14 }), ' ', fmt(t, 'graph.undo.action')), h('small', null, 'git reset --soft HEAD~1')) : null,
          canAmend ? h('button', {
            className: 'gsp-btn gsp-dact gsp-tone-warn',
            onClick: openAmend,
          }, h('span', null, h(GspIcon, { name: 'save', size: 14 }), ' ', fmt(t, 'graph.amend.action')), h('small', null, fmt(t, 'graph.amend.action.git'))) : null,
          h('div', { className: 'gsp-load-actions', role: 'group', 'aria-label': fmt(t, 'graph.drawer.load') },
            h('button', {
              className: 'gsp-btn gsp-dact',
              title: fmt(t, 'graph.drawer.load.git', { hash: row.short || hash }),
              onClick: () => onStart('rollback', { hash }),
            }, tl(t, gitMode, 'graph.drawer.load', { hash: row.short || hash })),
            h('button', {
              className: 'gsp-btn gsp-dact',
              onClick: () => onStart('rollbackSave', { hash }),
            }, tl(t, gitMode, 'graph.drawer.loadSave')),
            h('div', { className: 'gsp-note' }, fmt(t, 'graph.drawer.loadHint'), ' ',
              h('strong', null, currentSaveNumber > 0
                ? fmt(t, 'graph.drawer.keepCurrentSave', { n: currentSaveNumber })
                : fmt(t, 'graph.drawer.keepSaves')))),
          h('button', {
            className: 'gsp-btn gsp-dact',
            onClick: () => onSetBase(row),
          }, h('span', null, h(GspIcon, { name: 'diff', size: 14 }), ' ', tl(t, gitMode, 'graph.drawer.compare')), h('small', null, base ? '…' + base.short : 'git diff')),
          base && base.hash !== hash ? h('button', {
            className: 'gsp-btn gsp-dact',
            onClick: () => onCompare(row),
          }, fmt(t, 'graph.drawer.compareTo') + ' (' + base.short + ')', h('small', null, 'git diff ' + base.short + '..' + (row.short || ''))) : null,
          h('button', {
            className: 'gsp-btn gsp-dact gsp-tone-ai',
            onClick: () => onAgentTask && onAgentTask('explainCommit', { hash }),
          }, h('span', null, h(GspIcon, { name: 'sparkles', size: 14 }), ' ', tl(t, gitMode, 'save.aiExplain')), h('small', null, 'git show ' + (row.short || '')))),

        undoAsk && canUndo ? h('div', { className: 'gsp-safety gsp-attn', role: 'alert' },
          h('div', { className: 'gsp-card-title' }, fmt(t, 'graph.undo.confirmTitle', { subject: row.subject || fmt(t, 'graph.noSubject') })),
          h('div', { className: 'gsp-rescue-body' }, fmt(t, 'graph.undo.confirmBody')),
          undoErr ? h('div', { className: 'gsp-safety-err' }, undoErr) : null,
          h('div', { className: 'gsp-safety-actions' },
            h('button', {
              type: 'button', className: 'gsp-btn gsp-small gsp-tone-warn', disabled: undoBusy,
              onClick: runUndo,
            }, undoBusy ? fmt(t, 'graph.undo.busy') : fmt(t, 'graph.undo.confirm')),
            h('button', {
              type: 'button', className: 'gsp-btn gsp-small gsp-btn-view', disabled: undoBusy,
              onClick: () => { setUndoAsk(false); setUndoErr('') },
            }, fmt(t, 'graph.undo.cancel')))) : null,

        amendAsk && !amendSafety ? h('div', { className: 'gsp-safety gsp-attn', role: 'alert' },
          h('div', { className: 'gsp-card-title' }, fmt(t, 'graph.amend.ask', { n: num.replace('#', '') })),
          amendScope ? h('div', { className: 'gsp-rescue-body' }, amendScopeText(t, amendScope)) : null,
          savePaths(amendScope?.paths),
          !amendScope && !amendScopeErr ? h('div', { className: 'gsp-note' }, fmt(t, 'common.loading')) : null,
          amendScopeErr ? h('div', { className: 'gsp-safety-err' }, amendScopeErr) : null,
          !canAmend ? h('div', { className: 'gsp-safety-err' }, fmt(t, 'graph.amend.stale')) : null,
          h('input', {
            className: 'gsp-input', style: { marginTop: 8 },
            value: amendMsg, disabled: amendBusy,
            placeholder: fmt(t, 'graph.amend.placeholder'),
            onChange: e => changeAmendMsg(e.target.value),
          }),
          h('div', { className: 'gsp-note' }, fmt(t, 'graph.amend.keepHint')),
          amendErr ? h('div', { className: 'gsp-safety-err' }, amendErr) : null,
          h('div', { className: 'gsp-safety-actions' },
            h('button', {
              type: 'button', className: 'gsp-btn gsp-small gsp-tone-warn',
              disabled: amendBusy || !canAmend || !amendScope || amendScope.scope === 'nothing',
              onClick: confirmAmend,
            }, amendBusy ? fmt(t, 'graph.amend.busy') : fmt(t, 'graph.amend.confirm')),
            h('button', {
              type: 'button', className: 'gsp-btn gsp-small gsp-btn-view', disabled: amendBusy,
              onClick: closeAmend,
            }, fmt(t, 'graph.amend.cancel')))) : null,

        amendSafety ? h(SafetyCard, {
          t, gitMode, safety: amendSafety, busy: amendSafetyBusy, error: amendSafetyErr,
          onIgnore: ignoreAmend, onForce: forceAmend, onCancel: closeAmend,
        }) : null,

        h('div', { className: 'gsp-drawer-h', style: { marginTop: 8 } }, tl(t, gitMode, 'graph.drawer.files')),
        files === null
          ? h('div', { className: 'gsp-note' }, fmt(t, 'common.loading'))
          : (files.length === 0
            ? h('div', { className: 'gsp-note' }, fmt(t, 'common.noChanges'))
            : h('div', { className: 'gsp-drawer-files' }, files.map(f => h('div', { key: f.path },
              h('div', {
                className: 'gsp-hist-file', style: { cursor: 'pointer' },
                onClick: () => setOpenFile(openFile === f.path ? null : f.path),
              },
                h('span', { className: 'gsp-stat gsp-add' }, f.binary ? '·bin' : '+' + (f.adds || 0)),
                h('span', { className: 'gsp-stat gsp-del' }, f.binary ? '     ' : '-' + (f.dels || 0)),
                h('span', { className: 'gsp-dots2', title: pathLabel(f) }, pathLabel(f)),
                f.binary ? null : h('button', {
                  className: 'gsp-viewbtn gsp-small', type: 'button',
                  disabled: busyPath === f.path,
                  onClick: (e) => { e.stopPropagation(); return restoreOne(f.path) },
                }, busyPath === f.path ? fmt(t, 'common.loading') : fmt(t, 'graph.drawer.restoreFile'))),
              restoreErr?.path === f.path ? h('div', restoreErr.note
                ? { className: 'gsp-note', role: 'status' } : { className: 'gsp-err', role: 'alert' }, restoreErr.message) : null,
              openFile === f.path && !f.binary
                ? h(FileHistoryDiff, { api2, t, hash, path: f.path, parents: row.parents })
                : null)))),

        h('div', { className: 'gsp-tagbox' },
          h('input', {
            className: 'gsp-input', style: { flex: 1, minWidth: 90 },
            value: tagName, placeholder: fmt(t, 'graph.tag.ph'),
            onChange: e => setTagName(e.target.value),
          }),
          h('button', { className: 'gsp-btn gsp-small', onClick: createTag }, h(GspIcon, { name: 'plus', size: 14 }), fmt(t, 'graph.tag.create'))),
        tagErr ? h('div', { className: 'gsp-err' }, tagErr) : h('div', { className: 'gsp-note' }, fmt(t, 'graph.tag.hint')))
    }

    /** 单文件时光机：parent..hash 的 diff（根提交没有 parent，直接看新增内容）。*/
    function FileHistoryDiff({ api2, t, hash, path, parents }) {
      const [diff, setDiff] = useState(null)
      useEffect(() => {
        let alive = true
        const from = (parents && parents[0]) || hash
        api2('compareFile', { from, to: hash, path }).then(out => { if (alive) setDiff(out) })
        return () => { alive = false }
      }, [api2, hash, path, parents])
      if (!diff) return h('div', { className: 'gsp-note' }, fmt(t, 'common.loading'))
      if (!diff.ok) return h('div', { className: 'gsp-err' }, (diff.error && diff.error.message) || fmt(t, 'common.error'))
      return h('div', { className: 'gsp-diff', style: { padding: '2px 0 6px' } }, historyDiffBody(diff, t))
    }

    function historyDiffBody(diff, t) {
      const view = diff.file || diff.diff || {}
      if (view.binary) return h('div', { className: 'gsp-note' }, fmt(t, 'diff.binary'))
      if (view.hunks?.length) return h(DiffLines, { hunks: view.hunks, t })
      if (view.renameFrom) return h('div', { className: 'gsp-note gsp-rename' }, pathLabel(view))
      return h('div', { className: 'gsp-note' }, fmt(t, 'diff.empty'))
    }

    // ── 版本树：穿越对比 ────────────────────────────────────────────────────────
    function ComparePanel({ api2, t, cmp, onClear }) {
      const [path, setPath] = useState(null)
      const [diff, setDiff] = useState(null)
      useEffect(() => { setPath(null); setDiff(null) }, [cmp])
      useEffect(() => {
        if (!path || !cmp) return undefined
        let alive = true
        setDiff(null)
        api2('compareFile', { from: cmp.from, to: cmp.to, path }).then(out => { if (alive) setDiff(out) })
        return () => { alive = false }
      }, [api2, cmp, path])
      const files = (cmp && cmp.files) || []
      const sum = (cmp && cmp.summary) || { files: 0, adds: 0, dels: 0 }
      return h('div', { className: 'gsp-drawer' },
        h('div', { className: 'gsp-drawer-h' },
          h('span', null, fmt(t, 'graph.cmp.title')),
          h('span', { className: 'gsp-pill' }, cmp.baseLabel || ''),
          h('span', { className: 'gsp-pill gsp-branch' }, (cmp.targetLabel || '')),
          h('span', { style: { flex: 1 } }),
          h('button', { className: 'gsp-btn gsp-ghost gsp-small', onClick: onClear }, fmt(t, 'graph.cmp.clear'))),
        sum.files === 0
          ? h('div', { className: 'gsp-note' }, fmt(t, 'graph.cmp.same'))
          : [
            h('div', { className: 'gsp-note', key: 'sum' },
              fmt(t, 'graph.cmp.files', { n: sum.files }) + '  +' + sum.adds + '/-' + sum.dels),
            h('div', { className: 'gsp-drawer-files', key: 'files' }, files.map(f => h('div', {
              className: 'gsp-hist-file', key: f.path, style: { cursor: 'pointer' },
              onClick: () => setPath(path === f.path ? null : f.path),
            },
              h('span', { className: 'gsp-stat gsp-add' }, f.binary ? '·bin' : '+' + (f.adds || 0)),
              h('span', { className: 'gsp-stat gsp-del' }, f.binary ? '     ' : '-' + (f.dels || 0)),
              h('span', { className: 'gsp-dots2', title: pathLabel(f) }, pathLabel(f))))),
            path ? h('div', { className: 'gsp-diff', key: 'diff' },
              !diff ? h('div', { className: 'gsp-note' }, fmt(t, 'common.loading'))
                : !diff.ok ? h('div', { className: 'gsp-err' }, (diff.error && diff.error.message) || fmt(t, 'common.error'))
                  : historyDiffBody(diff, t)) : null,
          ])
    }

    // ── 版本树主视图 ────────────────────────────────────────────────────────────
    /** 一个提交/未存档节点：HEAD 虚线环 + 合并双环 + 实心圆点（纯 SVG，不依赖字体图形）。 */
    function graphKnob(r) {
      const cx = r.lane * LANE_W + LANE_W / 2
      const col = laneColor(typeof r.colorIndex === 'number' ? r.colorIndex : r.lane)
      if (r.kind === 'wip') {
        return h('g', { key: 'n' + r.hash },
          h('circle', {
            cx, cy: r.cy, r: 5.6, fill: 'none', stroke: col,
            strokeWidth: 1.6, strokeDasharray: '2.5 2.5', className: 'gsp-wip-ring',
          }),
          h('circle', { cx, cy: r.cy, r: 1.9, fill: col, opacity: 0.85 }))
      }
      return h('g', { key: 'n' + r.hash },
        r.isHead ? h('circle', {
          cx, cy: r.cy, r: 9.4, fill: 'none', stroke: 'var(--gsp-accent)',
          strokeWidth: 1.3, strokeDasharray: '2.4 2.6', opacity: 0.95,
        }) : null,
        r.isMerge ? h('circle', { cx, cy: r.cy, r: 7.4, fill: 'none', stroke: col, strokeWidth: 1.3, opacity: 0.75 }) : null,
        h('circle', { cx, cy: r.cy, r: 4.8, fill: col, stroke: 'var(--gsp-bg)', strokeWidth: 1.8 }))
    }

    /** 撤回接口的错误码 → 中英文案；未知错误退回宿主原文。 */
    function undoErrorText(t, out) {
      const raw = out && out.error
      const code = raw && typeof raw === 'object' ? (raw.code || '') : String(raw || '')
      const map = {
        stale: 'graph.undo.err.stale',
        pushed: 'graph.undo.err.pushed',
        'no-parent': 'graph.undo.err.no-parent',
        'merge-commit': 'graph.undo.err.merge',
        'in-progress': 'graph.undo.err.in-progress',
        detached: 'graph.undo.err.detached',
        'empty-repo': 'graph.undo.err.empty',
        'remote-check-failed': 'graph.undo.err.remote',
        'reset-failed': 'graph.undo.err.reset',
        'not-repo': 'graph.undo.err.notrepo',
      }
      const key = map[code]
      const message = key
        ? fmt(t, key)
        : ((out && (out.message || (raw && raw.message))) || fmt(t, 'graph.undo.err.generic'))
      return fmt(t, 'graph.undo.failed', { msg: message })
    }

    /** 并入范围 → 一句人话；数量取后端预演结果。 */
    function amendScopeText(t, scope) {
      const out = scope || {}
      if (out.scope === 'staged') return fmt(t, 'graph.amend.scope.staged', { n: (out.paths || out.stagedFiles || []).length })
      if (out.scope === 'all') return fmt(t, 'graph.amend.scope.all', { n: (out.paths || out.changedFiles || []).length })
      if (out.scope === 'message') return fmt(t, 'graph.amend.scope.message')
      return fmt(t, 'graph.amend.scope.nothing')
    }

    /** 并入失败：宿主给的 plain 最具体，优先展示，不做二次包装。 */
    function amendErrorText(t, out) {
      if (saveErrorKey(out)) return fmt(t, saveErrorKey(out))
      if (out && out.plain) return String(out.plain)
      const raw = out && out.error
      const code = raw && typeof raw === 'object' ? (raw.code || '') : String(raw || '')
      const map = {
        stale: 'graph.undo.err.stale',
        pushed: 'graph.undo.err.pushed',
        'in-progress': 'graph.undo.err.in-progress',
        detached: 'graph.undo.err.detached',
        'not-repo': 'graph.undo.err.notrepo',
      }
      if (map[code]) return fmt(t, map[code])
      return (out && (out.message || (raw && raw.message))) || fmt(t, 'graph.undo.err.generic')
    }

    function CommitGraph({ api2, t, gitMode, snap, onStart, onQuickSave, saving, onMutated, onGoFiles, refreshKey, initialOpenHash, __initialData, onAgentTask, onAskContext }) {
      // __initialData 仅供 node:test 直接渲染主视图（真实运行时永远为 null，由 useEffect 拉取）
      const [data, setData] = useState(__initialData || null)
      const [err, setErr] = useState('')
      const [retry, setRetry] = useState(0)
      const [scope, setScope] = useState('all')
      const [branchFilter, setBranchFilter] = useState('')
      const [query, setQuery] = useState('')
      const [searchMode, setSearchMode] = useState('message')
      const [codeHashes, setCodeHashes] = useState(null)
      const [codeBusy, setCodeBusy] = useState(false)
      const [codeErr, setCodeErr] = useState('')
      const [folded, setFolded] = useState(true)
      const [openHash, setOpenHash] = useState(initialOpenHash || null)
      const [base, setBase] = useState(null)
      const [cmp, setCmp] = useState(null)
      const [focusHash, setFocusHash] = useState(null)
      const [toast, setToast] = useState('')
      const [undoReload, setUndoReload] = useState(false)
      const scroller = useRef(null)

      useEffect(() => {
        let alive = true
        api2('graph', { limit: 80, scope }).then(out => {
          if (!alive) return
          if (!out?.ok || out.graph?.error) {
            setErr(out?.graph?.plain || readErrorText(t, readFailure(out)))
            return
          }
          setErr('')
          setData(unwrapGraphPayload(out))
        })
        return () => { alive = false }
      }, [api2, scope, refreshKey, retry])

      const commits = (data && data.commits) || []
      const rows = (data && data.graph && data.graph.rows) || []
      const total = commits.length
      const runCodeSearch = async () => {
        const keyword = query.trim()
        if (!keyword) { setCodeHashes(null); setCodeErr(''); return }
        setCodeBusy(true)
        setCodeErr('')
        const out = await api2('historySearch', { keyword, limit: 200, scope })
        setCodeBusy(false)
        if (!out || !out.ok) {
          setCodeHashes(new Set())
          setCodeErr((out && out.error && out.error.message) || fmt(t, 'common.error'))
          return
        }
        const res = out.result || out
        setCodeHashes(new Set(res.hashes || (res.commits || []).map(c => c.hash)))
      }
      const switchSearchMode = next => {
        setSearchMode(next)
        setCodeHashes(null)
        setCodeErr('')
      }
      const lanes = []
      for (const c of commits) {
        const refList = Array.isArray(c.refs) ? c.refs : []
        for (const r of refList) {
          if ((r.type === 'branch' || r.type === 'remote' || (r.type === 'head' && r.name && r.name !== 'HEAD')) && lanes.indexOf(r.name) < 0) lanes.push(r.name)
        }
      }

      // 过滤：范围 → 分支可达 → 搜索 → 折叠 → 重新布局
      let visible = rows
      if (branchFilter) {
        const tipRef = commits.filter(c => (c.refs || []).some(r => r.name === branchFilter))[0]
        const tip = tipRef ? tipRef.hash : ''
        const reach = tip ? reachableCommits(commits, tip) : new Set()
        visible = visible.filter(r => r.kind === 'wip' ? true : reach.has(r.hash))
      }
      if (searchMode === 'code') {
        if (codeHashes) visible = visible.filter(r => r.kind === 'wip' ? true : codeHashes.has(r.hash))
      } else if (query.trim()) {
        const q = query.trim().toLowerCase()
        visible = visible.filter(r => r.kind === 'wip' ? true : String(r.subject || '').toLowerCase().indexOf(q) >= 0)
      }
      const collapsed = collapseRuns(visible, { force: folded })
      const laid = visibleLayout(collapsed.rows)
      const commitsShown = collapsed.rows.filter(r => r.kind === 'commit').length

      useEffect(() => {
        if (!focusHash || !scroller.current) return
        const el = scroller.current.querySelector('[data-hash="' + focusHash + '"]')
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }, [focusHash, laid.rows.length])

      const openRow = (row) => {
        setOpenHash(openHash === row.hash ? null : row.hash)
        setFocusHash(row.hash)
      }
      const setBaseRow = (row) => { setBase({ hash: row.hash, short: row.short, subject: row.subject }); setCmp(null) }
      const compareRow = async (row) => {
        if (!base) { setToast(fmt(t, 'graph.needBase')); return }
        if (base.hash === row.hash) return
        setToast('')
        setCmp(null)
        const out = await api2('compareCommits', { from: base.hash, to: row.hash })
        if (!out || !out.ok) { setToast((out && out.error && out.error.message) || fmt(t, 'common.error')); return }
        setCmp({
          from: base.hash, to: row.hash,
          baseLabel: base.short, targetLabel: row.short,
          files: (out.compare && out.compare.files) || [],
          summary: (out.compare && out.compare.summary) || { files: 0, adds: 0, dels: 0 },
        })
      }
      const restoreDone = (path, num) => {
        setToast(fmt(t, 'graph.restored', { p: path, n: num.replace('#', '') }))
        setFocusHash(openHash)
      }
      // 撤回当前分支 HEAD：成功后关闭旧抽屉，把图定位到新的 HEAD；重新存档走普通存档流程。
      const undoHead = async (row) => {
        if (!snap || !snap.root || !snap.branch || snap.detached) {
          return { ok: false, error: 'stale' }
        }
        const out = await api2('undoLastSave', {
          repo: snap.root, branch: snap.branch, head: row.hash,
        })
        if (!out || !out.ok) return out || { ok: false, error: 'undo-failed' }
        setOpenHash(null)
        if (out.refreshFailed || !out.snapshot) {
          setUndoReload(true)
          setToast(fmt(t, 'graph.undo.refreshFailed'))
          return out
        }
        setUndoReload(false)
        setFocusHash(out.snapshot.head && out.snapshot.head.hash)
        setToast(fmt(t, 'graph.undo.done'))
        if (onMutated) onMutated()
        return out
      }
      // 并入当前分支 HEAD：成功后关闭旧抽屉并刷新历史，不产生新的存档号。
      const amendSave = async (row, message, token, riskConfirmed) => {
        if (!snap || !snap.root || !snap.branch || snap.detached) {
          return { ok: false, error: 'stale' }
        }
        const out = await api2('amendLastSave', {
          repo: snap.root, branch: snap.branch, head: row.hash, message: message || '', token,
          ...(riskConfirmed ? { riskConfirmed: true } : {}),
        })
        if (out?.committed) {
          setToast(committedWarning(t, out))
          setOpenHash(null)
          if (onMutated) onMutated()
          return out
        }
        if (!out || !out.ok) return out || { ok: false, error: 'amend-failed' }
        setOpenHash(null)
        setToast(fmt(t, 'graph.amend.done', { n: saveNumber(row, total) }))
        if (onMutated) onMutated()
        return out
      }

      const hasChanges = !!((snap && snap.summary && ((snap.summary.changed || 0) > 0 || (snap.summary.staged || 0) > 0)) || (data && (data.changed || 0) > 0))
      const quickScope = hasChanges ? saveScope(t, snap?.summary || {}) : fmt(t, 'common.noChanges')
      const quickLabel = saving ? fmt(t, 'busy.save') : tl(t, gitMode, 'graph.quickSave')
      const quickDisabled = saving || !hasChanges || !!snap?.summary?.conflicts
      const graphWarning = err ? h('div', { className: 'gsp-err', role: 'alert' },
        fmt(t, 'graph.err'), ' · ', err, ' ',
        h('button', { type: 'button', className: 'gsp-btn gsp-small', onClick: () => setRetry(n => n + 1) },
          fmt(t, 'common.retry'))) : null
      if (!data) {
        return h('div', { className: 'gsp-body' },
          graphWarning || h('div', { className: 'gsp-loading' }, fmt(t, 'graph.loading')))
      }
      if (rows.length === 0) {
        return h('div', { className: 'gsp-empty' }, graphWarning,
          h('h4', null, tl(t, gitMode, 'history.title')),
          h('p', null, fmt(t, 'graph.empty')),
          h('p', { className: 'gsp-note' }, fmt(t, 'graph.emptyHint')),
          h('button', {
            className: 'gsp-btn gsp-go',
            disabled: quickDisabled, 'aria-busy': !!saving,
            onClick: onQuickSave,
            title: quickScope,
          }, quickLabel), h('span', { className: 'gsp-note' }, quickScope))
      }
      const openRowData = openHash ? rows.find(r => r.hash === openHash) : null
      const head = snap?.head === undefined ? data.head : snap.head
      const headHash = typeof head === 'string' ? head : head?.hash
      const headRow = rows.find(r => head === undefined ? r.isHead : r.hash === headHash)

      // 地铁图：一条连续 SVG 轨道 + 与节点逐行对齐的存档条（绝对定位，不再堆叠卡片）。
      const graphSvg = h('svg', {
        className: 'gsp-gsvg', width: laid.width, height: laid.height + 6,
        viewBox: '0 0 ' + laid.width + ' ' + (laid.height + 6),
        'aria-hidden': 'true',
      },
        h('g', { className: 'gsp-wires' }, laid.edges.map(e => h('path', {
          key: e.from + '>' + e.to,
          d: e.path,
          fill: 'none',
          stroke: laneColor(e.colorIndex),
          strokeWidth: e.kind === 'wip' ? 1.6 : 2.2,
          strokeDasharray: e.kind === 'wip' ? '4 4' : undefined,
          strokeLinecap: 'round',
          opacity: e.kind === 'wip' ? 0.65 : 0.95,
        }))),
        h('g', { className: 'gsp-knobs' }, laid.rows.map(r => graphKnob(r))))

      const trackCards = laid.rows.map(r => h('div', {
        className: 'gsp-slot gsp-slot-abs',
        key: r.hash,
        'data-hash': r.hash,
        style: { top: r.y + 3, height: ROW_H - 8, left: laid.width + 12 },
      },
        r.gap ? h('div', { className: 'gsp-gapchip' }, fmt(t, 'graph.hidden', { n: r.gap })) : null,
        r.tail ? h('div', { className: 'gsp-gapchip' }, '… ' + fmt(t, 'graph.hidden', { n: r.tail })) : null,
        h(SaveCard, {
          row: r, total, t, gitMode,
          accent: laneColor(typeof r.colorIndex === 'number' ? r.colorIndex : r.lane),
          active: openHash === r.hash,
          focus: focusHash === r.hash,
          comparing: !!base,
          onOpen: openRow,
          onGoFiles: onGoFiles || (() => {}),
          onCompare: compareRow,
        })))

      const sumText = fmt(t, 'graph.showing', { n: commitsShown })
        + (collapsed.hidden ? ' · ' + fmt(t, 'graph.hidden', { n: collapsed.hidden }) : '')
        + (searchMode === 'code'
          ? ' · ' + (codeBusy
            ? fmt(t, 'graph.searching')
            : codeHashes
              ? (codeHashes.size ? fmt(t, 'graph.codeHits', { n: codeHashes.size }) : fmt(t, 'graph.codeEmpty'))
              : '')
          : '')

      const trackView = h('div', { className: 'gsp-gtrack', style: { height: laid.height + 6 } }, graphSvg, trackCards)

      return h('div', { className: 'gsp-gwrap' },
        graphWarning,
        h(HeatStrip, { heat: data.heat, t, tags: (data.tags || []).length, commits: total }),
        undoReload ? h('div', { className: 'gsp-safety', role: 'alert' },
          h('div', { className: 'gsp-rescue-title' }, fmt(t, 'graph.undo.refreshFailed')),
          h('div', { className: 'gsp-safety-actions' },
            h('button', {
              type: 'button', className: 'gsp-btn gsp-small gsp-tone-save',
              onClick: () => { setUndoReload(false); if (onMutated) onMutated() },
            }, h(GspIcon, { name: 'refresh', size: 14 }), fmt(t, 'graph.undo.reload')))) : null,
        h('div', { className: 'gsp-gtoolbar' },
          h('button', {
            className: 'gsp-viewbtn' + (scope === 'all' ? ' gsp-on' : ''),
            onClick: () => setScope('all'),
          }, tl(t, gitMode, 'graph.scopeAll')),
          h('button', {
            className: 'gsp-viewbtn' + (scope === 'current' ? ' gsp-on' : ''),
            onClick: () => setScope('current'),
          }, tl(t, gitMode, 'graph.scopeCurrent')),
          h('select', {
            className: 'gsp-gsel', value: branchFilter,
            onChange: e => setBranchFilter(e.target.value),
          }, [h('option', { value: '', key: '' }, fmt(t, 'graph.allBranches'))].concat(
            lanes.map(n => h('option', { value: n, key: n }, n)))),
          h('button', {
            className: 'gsp-viewbtn' + (searchMode === 'message' ? ' gsp-on' : ''),
            onClick: () => switchSearchMode('message'),
          }, tl(t, gitMode, 'graph.mode.message')),
          h('button', {
            className: 'gsp-viewbtn' + (searchMode === 'code' ? ' gsp-on' : ''),
            onClick: () => switchSearchMode('code'),
          }, tl(t, gitMode, 'graph.mode.code')),
          h('label', { className: 'gsp-searchbox' },
            h(GspIcon, { name: 'search', size: 14 }),
            h('input', {
              className: 'gsp-gsearch', value: query,
              'aria-label': fmt(t, searchMode === 'code' ? 'graph.mode.code' : 'graph.mode.message'),
              placeholder: fmt(t, searchMode === 'code' ? 'graph.searchCodePh' : 'graph.search'),
              onChange: e => { setQuery(e.target.value); if (searchMode === 'code') setCodeHashes(null) },
              onKeyDown: e => { if (e.key === 'Enter' && searchMode === 'code') runCodeSearch() },
            })),
          searchMode === 'code'
            ? h('button', {
              className: 'gsp-viewbtn', disabled: codeBusy || !query.trim(),
              onClick: runCodeSearch,
            }, codeBusy ? fmt(t, 'graph.searching') : fmt(t, 'graph.searchRun'))
            : null,
          // 按钮写"下一步动作"：折叠时点它展开，展开后点它折叠。
          h('button', {
            className: 'gsp-viewbtn' + (folded ? ' gsp-on' : ''),
            onClick: () => setFolded(!folded),
          }, fmt(t, folded ? 'graph.unfold' : 'graph.fold'))),
        codeErr ? h('div', { className: 'gsp-note' }, fmt(t, 'graph.codeErr', { msg: codeErr })) : null,
        h('div', { className: 'gsp-gbody', ref: scroller },
          h('div', { className: 'gsp-gsum' }, sumText),
          trackView),
        openRowData
          ? h(SaveDrawer, {
            api2, t, gitMode, row: openRowData, total, snap, base,
            currentSaveNumber: headRow ? saveNumber(headRow, total) : null,
            onStart, onMutated,
            onSetBase: setBaseRow,
            onCompare: compareRow,
            onClose: () => setOpenHash(null),
            onRestored: restoreDone,
            onAgentTask,
            onUndoLastSave: undoHead,
            onAmendLastSave: amendSave,
          })
          : null,
        cmp ? h(ComparePanel, { api2, t, cmp, onClear: () => setCmp(null) }) : null,
        base && !cmp
          ? h('div', { className: 'gsp-cmpbar' },
            fmt(t, 'graph.cmp.base') + ': ' + base.short + ' · ' + (base.subject || ''),
            h('span', { style: { flex: 1 } }),
            h('button', { className: 'gsp-btn gsp-ghost gsp-small', onClick: () => setBase(null) }, fmt(t, 'graph.cmp.clear')))
          : null,
        h('div', { className: 'gsp-cmpbar' },
          h('button', {
            className: 'gsp-btn gsp-small gsp-go',
            disabled: quickDisabled, 'aria-busy': !!saving,
            onClick: onQuickSave,
            title: quickScope,
          }, quickLabel),
          h('span', { className: 'gsp-note' }, quickScope)),
        h(ContextualAiBar, {
          t, gitMode, view: 'history',
          branch: (snap && snap.branch) || (data && data.branch) || '',
          onAsk: onAskContext,
        }),
        toast ? h('div', { className: 'gsp-note' }, toast) : null)
    }


    // ── Phase 3: action flow (plan → confirm → execute → result) ───────────────
    // 立刻执行（无需确认）的动作：只读或只动索引/工作区、不丢内容。
    const IMMEDIATE = new Set(['stage', 'unstage', 'pull'])
    const SYNC_ACTIONS = new Set(['sync', 'push'])
    const DRAFT_ACTIONS = { stashPop: 'stash.pop', stashDrop: 'stash.drop', stashApply: 'stash.apply' }
    const RESTORE_ACTIONS = new Set(['revert', 'restore', 'discard'])

    /** 面板内的小工具：把文本复制到剪贴板，返回是否成功（失败时 UI 给可全选文本框）。*/
    async function copyText(text) {
      const value = String(text || '')
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(value)
          return true
        }
      } catch (err) { /* 降级到可全选文本框 */ }
      return false
    }

    /** 通过 api2 反查当前面板绑定的会话（与 triggerAgentTask 同一套绑定）。*/
    function panelSession(api2) {
      const sid = api2 && api2.gspSessionId
      if (!sid || !ctxRef.current) return null
      try { return ctxRef.current.sessions?.binding?.(sid)?.session || null } catch (err) { return null }
    }

    function panelSnapshot(api2) {
      const sid = api2 && api2.gspSessionId
      if (!sid) return null
      try { return storeFor(sid).snap || null } catch (err) { return null }
    }

    /** 后端 diagnose 网络失败时的本地兜底文本：保证用户总能把报错发给 AI。*/
    function buildDiagnosePrompt(payload = {}) {
      const kind = payload.kind === 'conflict' ? 'conflict' : payload.kind === 'nl' ? 'nl' : 'error'
      if (kind === 'conflict') {
        return [
          `我在 Git Save Point 里解决${payload.rebasing ? '变基' : '合并'}冲突时卡住了：${String(payload.path || '')}（还有 ${Number(payload.count || 0)} 个冲突块）。`,
          payload.rebasing ? '变基时 ours 是上游版本，theirs 是正在重放的本地提交。' : '',
          payload.text ? `冲突内容：\n${String(payload.text).slice(0, 2000)}` : '',
          '请用中文告诉我怎么逐块选择，以及处理完后如何继续。',
        ].filter(Boolean).join('\n')
      }
      if (kind === 'nl') {
        return [
          '我在 Git Save Point 自然语言指令栏输入了一句需要你帮忙判断和处理的 Git 需求：',
          `用户指令：${String(payload.text || '').trim()}`,
          '请结合当前仓库帮我在 Git Save Point 里完成（高风险操作前先确认）。',
        ].filter(Boolean).join('\n')
      }
      return [
        '我在用 Git Save Point 操作 Git 时遇到报错，需要你帮我判断原因并给出修复步骤。',
        payload.raw ? `原始报错：${String(payload.raw).slice(0, 2000)}` : '',
        payload.plain ? `白话解释：${String(payload.plain)}` : '',
        payload.action ? `我当时想做的事：${String(payload.action)}` : '',
        '请用中文说明：①为什么失败 ②最稳妥的修复步骤 ③以后怎么避免。',
      ].filter(Boolean).join('\n')
    }

    /** 优先塞进当前会话（与 triggerAgentTask 相同的可靠队列），失败就复制 + 全选文本框。*/
    async function deliverPrompt(prompt, getSession, copy = copyText) {
      const text = String(prompt || '')
      if (!text) return { ok: false, mode: 'empty', prompt: '' }
      let session = null
      try { session = getSession ? getSession() : null } catch (err) { session = null }
      if (session && typeof session.prompt === 'function') {
        try {
          const receipt = await session.prompt([{ type: 'text', text }], 'queue')
          if (receipt && receipt.ok && receipt.value && receipt.value.accepted === true) {
            return { ok: true, mode: 'session', prompt: text }
          }
        } catch (err) { /* 会话投递失败 → 降级复制 */ }
      }
      let copied = false
      try { copied = await copy(text) } catch (err) { copied = false }
      return { ok: true, mode: copied ? 'copied' : 'manual', prompt: text }
    }

    /** 「发给 AI 诊断」的完整链路：后端注入 → 会话投递 → 剪贴板，任一环成功即可用。*/
    async function runDiagnosis({ api2, payload = {}, getSession, copy = copyText } = {}) {
      let out = null
      try { out = api2 ? await api2('diagnose', payload) : null } catch (err) { out = null }
      if (out && out.ok && out.injected) return { ok: true, mode: 'injected', prompt: String(out.prompt || '') }
      const prompt = (out && out.ok && out.prompt) ? String(out.prompt) : buildDiagnosePrompt(payload)
      const get = getSession || (() => panelSession(api2))
      const delivered = await deliverPrompt(prompt, get, copy)
      return { ...delivered, local: !(out && out.ok) }
    }

    /** 「不知道远程地址怎么获取？」：小白 3 步说明 + 让 AI 手把手教。*/
    function RemoteGuide({ t, api2 }) {
      const [open, setOpen] = useState(false)
      const [note, setNote] = useState('')
      const [ask, setAsk] = useState('')
      const [busy, setBusy] = useState(false)
      async function teach() {
        if (busy) return
        setBusy(true)
        const snap = panelSnapshot(api2) || {}
        const prompt = fmt(t, 'remote.tutorPrompt', { cwd: snap.root || '', branch: snap.branch || '' })
        const out = await deliverPrompt(prompt, () => panelSession(api2))
        setBusy(false)
        setAsk(out.mode === 'manual' ? prompt : '')
        setNote(out.mode === 'session' ? fmt(t, 'remote.tutorSent')
          : out.mode === 'copied' ? fmt(t, 'remote.tutorCopied') : fmt(t, 'remote.tutorSelect'))
      }
      return h('div', { className: 'gsp-guide' },
        h('button', { className: 'gsp-viewbtn gsp-guide-toggle', type: 'button', onClick: () => setOpen(v => !v) },
          fmt(t, open ? 'remote.guideHide' : 'remote.guideToggle')),
        open ? h('div', { className: 'gsp-guide-body' },
          h('div', { className: 'gsp-note' }, fmt(t, 'remote.guideStep1')),
          h('div', { className: 'gsp-note' }, fmt(t, 'remote.guideStep2')),
          h('div', { className: 'gsp-note' }, fmt(t, 'remote.guideStep3')),
          h('pre', { className: 'gsp-guide-format' }, fmt(t, 'remote.guideFormat'))) : null,
        h('div', { className: 'gsp-cbtns' },
          h('button', { className: 'gsp-btn gsp-small gsp-tone-ai', type: 'button', disabled: busy, onClick: teach },
            h(GspIcon, { name: 'sparkles', size: 14 }), busy ? fmt(t, 'remote.tutorBusy') : fmt(t, 'remote.tutor'))),
        note ? h('div', { className: 'gsp-note' }, note) : null,
        ask ? h('textarea', { readOnly: true, value: ask, onFocus: e => { try { e.target.select() } catch (err) { /* no-op */ } } }) : null)
    }

    /** 同步/推送发现"还没配远程仓库"时，直接切到新手远程地址卡片。*/
    function needRemoteFlow(t, actionKey, input) {
      return {
        actionKey: 'setRemote', input: { name: 'origin' },
        afterRemote: { actionKey, input },
        plan: {
          action: 'setRemote', ok: true, title: fmt(t, 'error.remoteTitle'),
          titleGit: 'git remote add origin <url>', steps: [], scripts: [], confirm: null,
        },
        danger: null, tutor: null, needInput: true,
        missing: [fmt(t, 'config.remoteUrl')], busy: false, hint: null,
      }
    }

    /** 内嵌配置小表单：身份 / 远程地址 / 首次建立上游关联，保存后自动重试原操作。*/
    function ConfigFix({ t, api2, needs, onRetry }) {
      const [name, setName] = useState('')
      const [email, setEmail] = useState('')
      const [url, setUrl] = useState('')
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [remoteAsk, setRemoteAsk] = useState(false)
      const isUpstream = !!(needs && needs.kind === 'upstream')
      const wantsRemote = needs && (needs.kind === 'remote' || (needs.fields || []).includes('remote.url'))
      const showRemote = !!wantsRemote || remoteAsk
      async function apply() {
        setBusy(true)
        setErr('')
        const out = isUpstream && !showRemote
          ? await api2('execute', { actionKey: 'sync', input: {}, confirmed: true })
          : showRemote
            ? await api2('execute', { actionKey: 'setRemote', input: { name: 'origin', url: url.trim() }, confirmed: true })
            : await api2('execute', { actionKey: 'setIdentity', input: { name: name.trim(), email: email.trim() }, confirmed: true })
        setBusy(false)
        if (out && out.ok && out.result && out.result.ok) {
          onRetry()
          return
        }
        if (isUpstream && !showRemote && out && out.needInput && out.plan && out.plan.error === 'need-remote') {
          // 还没配远程地址：换成填地址的表单，避免"一键推送"无处可推。
          setRemoteAsk(true)
          setErr(fmt(t, 'error.upstreamNeedRemote'))
          return
        }
        setErr((out && out.result && out.result.error) || (out && out.error && out.error.message) || fmt(t, 'result.failed'))
      }
      const canApply = busy ? false
        : showRemote ? !!url.trim()
          : isUpstream ? true
            : !!name.trim() && !!email.trim()
      const titleKey = showRemote ? 'error.remoteTitle' : isUpstream ? 'error.upstreamTitle' : 'error.identityTitle'
      const bodyKey = showRemote ? 'error.remoteBody' : isUpstream ? 'error.upstreamBody' : 'error.identityBody'
      const saveKey = showRemote ? 'config.apply' : isUpstream ? 'config.upstreamApply' : 'config.apply'
      return h('div', { className: 'gsp-config' },
        h('div', { className: 'gsp-config-title' }, fmt(t, titleKey)),
        h('div', { className: 'gsp-note' }, fmt(t, bodyKey)),
        showRemote
          ? h('label', { className: 'gsp-param' }, fmt(t, 'config.remoteUrl'),
            h('input', { className: 'gsp-input', value: url, placeholder: 'https://github.com/you/repo.git', onChange: e => setUrl(e.target.value) }))
          : isUpstream
            ? null
            : [
              h('label', { className: 'gsp-param', key: 'n' }, fmt(t, 'params.identityName'),
                h('input', { className: 'gsp-input', value: name, onChange: e => setName(e.target.value) })),
              h('label', { className: 'gsp-param', key: 'e' }, fmt(t, 'params.identityEmail'),
                h('input', { className: 'gsp-input', value: email, placeholder: 'you@example.com', onChange: e => setEmail(e.target.value) })),
            ],
        err ? h('div', { className: 'gsp-err' }, err) : null,
        showRemote ? h(RemoteGuide, { t, api2 }) : null,
        h('div', { className: 'gsp-card-actions' },
          h('button', { className: 'gsp-btn gsp-go', disabled: !canApply, onClick: apply },
            busy ? fmt(t, isUpstream && !showRemote ? 'config.upstreamBusy' : 'config.saving') : fmt(t, saveKey))))
    }

    /** 把执行结果渲染成新手可读的结果卡 + 终端输出日志 + 内嵌配置表单。*/
    /** 「发给 AI 诊断」：会话投递优先，拿不到会话就自动复制，网络失败也在本地拼兜底文本。*/
    function DiagnoseButton({ api2, t, payload, label, className }) {
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState('')
      const [prompt, setPrompt] = useState('')
      const run = useCallback(async () => {
        if (!api2 || busy) return
        setBusy(true)
        const out = await runDiagnosis({ api2, payload: payload || {} })
        setBusy(false)
        setPrompt(out.mode === 'injected' || out.mode === 'session' ? '' : (out.prompt || ''))
        if (out.mode === 'injected') setNote(fmt(t, 'diagnose.sent'))
        else if (out.mode === 'session') setNote(fmt(t, 'diagnose.queued'))
        else if (out.mode === 'copied') setNote(fmt(t, 'diagnose.copied'))
        else if (out.mode === 'manual') setNote(fmt(t, 'diagnose.selectAll'))
        else setNote(fmt(t, 'diagnose.failed'))
      }, [api2, busy, payload, t])
      return h('div', { className: 'gsp-diag' },
        h('div', { className: 'gsp-cbtns' },
          h('button', { className: className || 'gsp-btn gsp-small', disabled: busy, 'aria-busy': busy, onClick: run },
            busy ? h('span', { className: 'gsp-spinner', 'aria-hidden': true }) : null, label || fmt(t, 'diagnose.button'))),
        note ? h('div', { className: 'gsp-note' }, note) : null,
        prompt ? h('textarea', { readOnly: true, value: prompt, onFocus: e => { try { e.target.select() } catch (err) { /* no-op */ } } }) : null)
    }

    /** 当 stderr 前面刷屏了大量 CRLF warning 时，把真正的 error:/fatal: 行提炼到最前面，
     *  避免用户和「发给 AI 诊断」都被上百行 warning 淹没、看不到真实报错。*/
    function focusErrorLines(text, maxLen = 2000) {
      const s = String(text || '').trim()
      if (!s) return ''
      const lines = s.split(/\r?\n/)
      const keyLines = lines.filter(ln => /^(?:error:|fatal:|hint:)/i.test(ln.trim()))
      if (keyLines.length > 0 && lines.length > keyLines.length + 5) {
        const omitted = lines.length - keyLines.length
        const head = keyLines.join('\n')
        const note = `\n…（已折叠 ${omitted} 行 warning/普通输出）`
        return (head + note).slice(0, maxLen)
      }
      return s.length > maxLen ? '…\n' + s.slice(-maxLen) : s
    }

    async function triggerAgentTask(api2, kind, extra, delivery) {
      const { sessionId, cwd, getSession, onPrepared } = delivery
      try {
        const session = getSession()
        if (!session || typeof session.prompt !== 'function') return { ok: false, error: 'no-session' }
        const out = await api2('agentTask', { ...extra, kind })
        if (!out?.ok) return out || { ok: false, error: 'no-receipt' }
        if (!out.requestId || !out.prompt) return { ok: false, error: 'no-receipt' }
        if (out.sessionId !== sessionId || (cwd && out.cwd !== cwd) ||
            getSession() !== session || !onPrepared(out)) {
          return { ok: false, error: 'scope-changed' }
        }
        const receipt = await session.prompt([{ type: 'text', text: out.prompt }], 'queue', undefined, out.requestId)
        if (!receipt?.ok || receipt.value?.accepted !== true) {
          return { ok: false, error: receipt?.error || 'no-receipt' }
        }
        return { ok: true, requestId: out.requestId }
      } catch (err) {
        return { ok: false, error: { message: String(err?.message || err) } }
      }
    }

    function rollbackStep(t, plan, cmd) {
      if (plan?.action !== 'rollback' && plan?.action !== 'rollbackSave') return cmd
      const step = plan?.steps?.find(s => s.display === cmd)
      if (step?.internal === 'checkoutTree') return cmd.split('  #')[0] + '  # ' + fmt(t, 'rollback.index')
      if (step?.internal === 'prune') return '# ' + fmt(t, 'rollback.cleanup')
      return cmd
    }

    function retainedNotice(t, applied) {
      const dir = applied?.writeback?.directory
      const removed = applied?.cleanup?.directory
      return [dir && fmt(t, 'rollback.writeback', { dir }), removed && fmt(t, 'rollback.retained', { dir: removed })]
        .filter(Boolean).join(' ')
    }

    function RunResult({ out, t, api2, onClose, onRetry }) {
      if (!out) return null
      const ok = !!(out.ok && out.result && out.result.ok)
      const unknown = !ok && !out._preview && missingReceipt(out)
      const r = (out.result || {})
      const logs = (out.logs || []).filter(line => line.cmd || line.stderr || line.stdout)
      const notes = []
      if (r.writeback?.directory && !r.writeback.affected.length) notes.push(h('div', { className: 'gsp-note', key: 'writeback' },
        fmt(t, 'rollback.writeback', { dir: r.writeback.directory })))
      if (r.cleanup?.directory && !r.cleanup.affected.length) notes.push(h('div', { className: 'gsp-note', key: 'retained' },
        fmt(t, 'rollback.retained', { dir: r.cleanup.directory })))
      if (out.targetBranch) {
        notes.push(h('div', { className: 'gsp-note', key: 'branches' }, fmt(t, 'agent.saveBranches', {
          target: out.targetBranch, current: out.actualBranch || fmt(t, 'agent.unknownBranch'),
        })))
        if (!ok) notes.push(h('div', { className: 'gsp-note', key: 'retryGroups' },
          fmt(t, out.status === 'committed-unsynced' ? 'agent.groupUnsynced' : 'agent.groupStopped')))
      }
      if (out.completed?.length) {
        notes.push(h('div', { className: 'gsp-note gsp-ok', key: 'commits' },
          fmt(t, 'agent.savedGroups', { n: out.completed.length }),
          out.completed.map(group => h('div', { key: group.hash || group.message },
            (group.hash || '').slice(0, 7) + ' · ' + group.message, savePaths(group.paths)))))
      }
      if (out.remaining?.length) notes.push(h('div', { className: 'gsp-note', key: 'remaining' },
        fmt(t, 'proposal.commits.partial', { n: out.remaining.length }),
        out.remaining.map((g, i) => h('div', { key: i }, g.message, savePaths(g.paths)))))
      if (out.skipped?.length) notes.push(h('div', { className: 'gsp-note', key: 'skips' },
        fmt(t, 'agent.skippedGroups', { n: out.skipped.length })))
      const needs = (!ok && (r.needsConfig || out.needsConfig)) || null
      if (r.recoveryId) notes.push(h('div', { className: 'gsp-note gsp-ok', key: 'rec' }, fmt(t, 'result.recoveryNote')))
      if (ok && r.recoveryFailed) notes.push(h('div', { className: 'gsp-err', key: 'recf' }, fmt(t, 'result.recoveryFailed')))
      if (!ok) {
        const why = r.code === 'stash-incomplete' ? fmt(t, 'stash.partial')
          : r.code === 'stash-replayed' ? fmt(t, 'stash.replayed') : r.code === 'stash-unknown' ? fmt(t, 'stash.unknown')
          : r.code === 'stash-changed' ? fmt(t, 'stash.changed') : r.applied ? fmt(t, 'stash.kept') : r.code === 'stash-busy' ? fmt(t, 'stash.busy')
          : out.error === 'stale-plan' && (SYNC_ACTIONS.has(out._actionKey) || out._input?.previewId)
          ? fmt(t, 'sync.stale') : out.error === 'stale-stash' || r.code === 'stale-stash'
            ? fmt(t, r.executed ? 'stash.kept' : 'stash.stale')
            : r.error || out.message || (out.error && out.error.message) || fmt(t, 'result.failed')
        const saveError = saveErrorKey(out)
        notes.push(h('div', { className: 'gsp-err', key: 'why' }, unknown ? fmt(t, 'busy.network')
          : r.committed ? committedWarning(t, r) : saveError ? fmt(t, saveError) : why))
        if (r.failedStep) notes.push(h('div', { className: 'gsp-note', key: 'step' }, h(GspIcon, { name: 'close', size: 14 }), rollbackStep(t, out.plan, r.failedStep)))
        if (r.hint && !needs) notes.push(h('div', { className: 'gsp-note', key: 'hint' }, r.hint))
      }
      if (r.oid && out.plan?.action === 'stash') notes.push(h('div', { className: 'gsp-note gsp-stash-target', key: 'draft' },
        fmt(t, 'stash.created', { oid: r.oid })))
      const rawFromLogs = logs.map(l => (l && (l.stderr || l.stdout)) || '').filter(Boolean).join('\n')
      const rawErr = focusErrorLines(rawFromLogs || r.raw || (out.error && out.error.message) || r.error || '', 2000)
      return h('div', { className: 'gsp-runresult' },
        h('div', { className: 'gsp-runresult-head' },
          h('span', { className: ok ? 'gsp-ok' : 'gsp-bad' }, r.code === 'stash-incomplete' ? fmt(t, 'stash.partialTitle')
            : unknown ? fmt(t, 'busy.unknown')
            : h('span', null, h(GspIcon, { name: ok ? 'check' : 'close', size: 14 }), ' ', fmt(t, ok ? 'result.ok' : 'result.failed'))),
          h('span', { style: { flex: 1 } }),
          !ok && onRetry ? h('button', { className: 'gsp-btn gsp-small', onClick: onRetry }, fmt(t, r.applied ? 'stash.retryDrop' : 'result.retry')) : null,
          h('button', { className: 'gsp-btn gsp-small', onClick: onClose, 'aria-label': fmt(t, 'busy.close') }, h(GspIcon, { name: 'close', size: 14 }))),
        notes,
        needs && onRetry ? h(ConfigFix, { t, api2, needs, onRetry }) : null,
        !ok ? h(DiagnoseButton, {
          t, api2,
          payload: {
            kind: 'error',
            raw: rawErr,
            plain: String(r.error || r.hint || ''),
            action: String(out._actionKey || ''),
          },
        }) : null,
        logs.length > 0 ? h('div', { className: 'gsp-term' }, logs.map((l, i) => h('div', { key: i },
          h('div', { className: 'gsp-term-cmd' }, '$ ' + rollbackStep(t, out.plan, l.cmd)),
          l.stdout ? h('pre', { className: 'gsp-term-out' }, l.stdout) : null,
          l.stderr ? h('pre', { className: 'gsp-term-err' }, l.code ? focusErrorLines(l.stderr, 4000) : l.stderr) : null))) : (
          !ok && r.raw ? h('div', { className: 'gsp-term' }, h('pre', { className: 'gsp-term-err' }, focusErrorLines(r.raw, 4000))) : null))
    }

    function CommitStylePicker({ t, style, custom, onSave, compact }) {
      const active = style || 'zh-summary'
      const [picked, setPicked] = useState(active)
      const [draft, setDraft] = useState(custom || '')
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState('')
      useEffect(() => { setPicked(active) }, [active])
      useEffect(() => { setDraft(custom || '') }, [custom])

      const savePatch = async (patch) => {
        if (!onSave || busy) return null
        setBusy(true)
        setNote('')
        const out = await onSave(patch)
        setBusy(false)
        if (!out || out.ok === false) setPicked(active)
        setNote(fmt(t, out && out.ok !== false ? 'style.saved' : 'style.failed'))
        return out
      }

      const pickOption = (id) => {
        setPicked(id)
        setNote('')
        if (id !== 'custom') {
          return savePatch({ commitStyle: id })
        }
        const trimmed = String(draft || '').trim()
        if (trimmed) {
          return savePatch({ commitStyle: 'custom', commitStyleCustom: trimmed })
        }
        return null
      }

      const saveCustom = () => {
        const trimmed = String(draft || '').trim()
        if (!trimmed) { setNote(fmt(t, 'style.customEmpty')); return null }
        return savePatch({ commitStyle: 'custom', commitStyleCustom: trimmed })
      }

      const meta = styleMetaOf(picked)
      const templates = ['style.tpl1', 'style.tpl2', 'style.tpl3']

      return h('div', { className: 'gsp-style-wrap' },
        h('div', { className: 'gsp-style-opts' }, COMMIT_STYLE_LIST.map(item => h('button', {
          key: item.id,
          type: 'button',
          disabled: busy,
          className: 'gsp-style-opt' + (picked === item.id ? ' gsp-on' : ''),
          onClick: () => pickOption(item.id),
        }, fmt(t, item.labelKey)))),
        !compact && picked !== 'custom'
          ? h('div', { className: 'gsp-style-ex' }, fmt(t, 'style.example', { ex: fmt(t, meta.exKey) }))
          : null,
        picked === 'custom'
          ? h('div', { className: 'gsp-style-custom' },
            h('div', { className: 'gsp-style-opts' }, templates.map(tk => h('button', {
              key: tk, type: 'button', className: 'gsp-ai-chip', disabled: busy,
              onClick: () => { setDraft(fmt(t, tk)); setNote('') },
            }, fmt(t, tk)))),
            h('div', { className: 'gsp-style-custom-row' },
              h('input', {
                className: 'gsp-input',
                value: draft,
                disabled: busy,
                placeholder: fmt(t, 'style.customPh'),
                onChange: e => { setDraft(e.target.value); if (note) setNote('') },
                onKeyDown: e => { if (e.key === 'Enter') { e.preventDefault(); saveCustom() } },
              }),
              h('button', {
                type: 'button',
                className: 'gsp-btn gsp-small gsp-go',
                disabled: busy,
                onClick: saveCustom,
              }, busy ? fmt(t, 'style.saving') : fmt(t, 'style.customSave'))))
          : null,
        note ? h('div', { className: 'gsp-note' }, note) : null)
    }

    function CommitStyleQuickBar({ t, style, custom, onSaveStyle, extra, compact }) {
      const [open, setOpen] = useState(false)
      const name = styleBadgeLabel(t, style, custom)
      return h('div', { className: compact ? 'gsp-dock-style' : undefined },
        h('div', { className: 'gsp-style-bar' },
          compact ? null : h('span', null, fmt(t, 'style.current', { name })),
          onSaveStyle ? h('button', {
            type: 'button',
            className: 'gsp-style-pill',
            onClick: () => setOpen(v => !v), 'aria-expanded': open,
            title: fmt(t, 'bench.style') + ' · ' + name,
          }, compact ? h('span', { className: 'gsp-style-name' }, name) : fmt(t, open ? 'style.done' : 'style.switch'),
          compact ? h(GspIcon, { name: 'chevron', direction: 'down', size: 10 }) : null) : null,
          extra || null),
        open && onSaveStyle ? h('div', { className: 'gsp-style-pop' },
          h(CommitStylePicker, {
            t, style, custom, compact: true,
            onSave: async (patch) => {
              const out = await onSaveStyle(patch)
              if (out && out.ok !== false && patch.commitStyle !== 'custom') setOpen(false)
              return out
            },
          })) : null)
    }

    function previewInput(t, actionKey, input) {
      if (actionKey !== 'stash' || String(input.message || '').trim()) return input
      return { ...input, message: fmt(t, 'stash.auto') + ' ' + new Date().toLocaleString() }
    }

    // 空说明也沿用预览的默认值，避免跨分钟执行时重新生成。
    function confirmedInput(flow) {
      const input = flow.input || {}
      if (flow.actionKey === 'stash' && flow.plan?.input?.stashToken) return flow.plan.input
      return (flow.actionKey === 'save' || flow.actionKey === 'stash') && !String(input.message || '').trim()
        ? { ...input, message: flow.plan?.message } : input
    }

    /** 操作确认卡：白话后果 + 参数编辑 + 可折叠命令预览 + 双模式教学。*/
    function ActionCard({ flow, t, gitMode, snap, api2, onInput, onConfirm, onCancel, onAgentTask, commitStyle, commitStyleCustom, onSaveStyle }) {
      const plan = flow.plan || {}
      const danger = flow.danger
      const actionKey = flow.actionKey
      const input = flow.input || {}
      const [showScripts, setShowScripts] = useState(!!gitMode)
      const [suggesting, setSuggesting] = useState(false)
      const [lastSuggested, setLastSuggested] = useState('')
      const isBranch = actionKey === 'branch' || actionKey === 'switchBranch' || actionKey === 'merge' || actionKey === 'branchDelete'
      const isSave = actionKey === 'save' || actionKey === 'rollbackSave'
      const rollback = actionKey === 'rollback' || actionKey === 'rollbackSave'
      const isStash = actionKey === 'stash'
      const sync = SYNC_ACTIONS.has(actionKey)
      const draft = DRAFT_ACTIONS[actionKey]
      const target = plan.target
      const syncLabel = input.force ? 'sync.force' : plan.firstPublish ? 'sync.link'
        : plan.steps?.length === 1 || actionKey === 'push' ? 'sync.send' : 'sync.plan'
      const confirmLabel = sync && target ? tl(t, gitMode, syncLabel, { branch: target.branchName })
        : draft ? tl(t, gitMode, draft) : null
      const rollbackTitle = rollback && tl(t, gitMode, 'history.' + actionKey) + ' ' + (plan.hash || '').slice(0, 7)
      const needsSavePlan = actionKey === 'save' || (actionKey === 'switchBranch' && input.mode === 'save')
      const unavailable = isStash ? !plan.ok : sync ? (!plan.ok || !plan.previewId || !target)
        : actionKey === 'rollbackSave' ? !plan.token : needsSavePlan ? !plan.token || plan.scope === 'nothing' : draft && !plan.oid
      const paths = input.paths || []
      const branches = ((snap && snap.branches) || []).filter(b => !b.current)
      const hint = flow.hint || null

      const missing = []
      if ((actionKey === 'branch' || actionKey === 'merge' || actionKey === 'branchDelete' || actionKey === 'switchBranch') && !String(input.branchName || '').trim()) missing.push(fmt(t, 'params.branchName'))
      if (actionKey === 'setIdentity') {
        if (!String(input.name || '').trim()) missing.push(fmt(t, 'params.identityName'))
        if (!String(input.email || '').trim()) missing.push(fmt(t, 'params.identityEmail'))
      }
      if (actionKey === 'setRemote' && !String(input.url || '').trim()) missing.push(fmt(t, 'config.remoteUrl'))

      async function suggest(auto = false) {
        if (!api2 || suggesting) return
        setSuggesting(true)
        const out = await api2('suggestMessage')
        setSuggesting(false)
        const next = out && out.ok && out.suggestion && (out.suggestion.text || out.suggestion.zh)
        if (next) {
          if (auto) {
            if (!input.message || input.message === lastSuggested) {
              setLastSuggested(next)
              onInput({ message: next })
            }
          } else if (!input.message || confirm(fmt(t, 'confirm.overwriteMsg'))) {
            // 空输入直接采用；已有内容则询问是否覆盖（新手不打架，进阶不丢稿）。
            setLastSuggested(next)
            onInput({ message: next })
          }
        }
      }

      async function saveAndRefreshStyle(patch) {
        if (!onSaveStyle) return null
        const out = await onSaveStyle(patch)
        if (out && out.ok !== false && (!input.message || input.message === lastSuggested)) {
          await suggest(true)
        }
        return out
      }

      const rows = []
      rows.push(h('div', { className: 'gsp-card-title', key: 'title' },
        fmt(t, 'confirm.title') + ' · ' + (sync ? (input.force ? fmt(t, 'params.force')
          : (gitMode && plan.titleGit) || fmt(t, 'sync.target')) : isStash ? tl(t, gitMode, 'actions.stash')
          : rollbackTitle || confirmLabel || (gitMode && plan.titleGit ? plan.titleGit : (plan.title || actionKey)))))

      if (flow.nlQuery && plan.scripts?.length > 1 && onAgentTask) {
        rows.push(h('button', { key: 'orchestrate', className: 'gsp-text-btn', type: 'button',
          onClick: () => onAgentTask('nlOrchestrate', { query: flow.nlQuery }) }, fmt(t, 'nl.orchestrate')))
      }
      if (actionKey === 'switchBranch' && hint) {
        rows.push(h('div', { className: 'gsp-note', key: 'hint' },
          (hint.dirty ? fmt(t, 'branch.dirtyTitle') + ' ' + fmt(t, 'branch.dirtyBody', { n: hint.changed || 0, name: input.branchName || '' }) : fmt(t, 'branch.cleanTitle', { name: input.branchName || '' }))))
        const modes = [
          { id: 'stash', label: 'branch.mode.stash', hintKey: 'branch.mode.stashHint' },
          { id: 'save', label: 'branch.mode.save', hintKey: 'branch.mode.saveHint' },
          { id: 'carry', label: 'branch.mode.carry', hintKey: 'branch.mode.carryHint' },
        ]
        rows.push(h('div', { key: 'modes' }, modes.map(m => h('label', { className: 'gsp-opt', key: m.id },
          h('input', {
            type: 'radio',
            name: 'gsp-switch-mode',
            checked: (input.mode || 'carry') === m.id,
            onChange: () => onInput({ mode: m.id }),
          }),
          h('span', null,
            fmt(t, m.label),
            h('span', { className: 'gsp-opt-hint' }, fmt(t, m.hintKey)))))))
      }

      if (draft) {
        if (plan.oid) rows.push(h('div', { className: 'gsp-note', key: 'draft' },
          [plan.ref, plan.oid, plan.subject].filter(Boolean).join(' · ')))
        if (plan.staged?.length) rows.push(h('div', { className: 'gsp-note', key: 'staged' },
          fmt(t, 'stash.staged', { n: plan.staged.length }), savePaths(plan.staged),
          actionKey !== 'stashDrop' ? fmt(t, 'stash.restoreBoth') : null))
        if (actionKey === 'stashPop' || actionKey === 'stashApply') rows.push(h('div',
          { className: actionKey === 'stashPop' ? 'gsp-err' : 'gsp-note', key: 'after' },
          fmt(t, actionKey === 'stashPop' ? 'stash.popRisk' : 'stash.keepRisk')))
        if (actionKey === 'stashDrop') rows.push(h('div', { className: 'gsp-err', key: 'drop' }, fmt(t, 'stash.dropRisk')))
        if (!plan.oid) rows.push(h('div', { className: 'gsp-err', key: 'expired' }, fmt(t, 'stash.stale')))
      } else if (rollback) {
        if (plan.commitTarget) rows.push(h('div', { className: 'gsp-note', key: 'ref' },
          plan.commitTarget.branch, ' ', plan.commitTarget.head?.slice(0, 12)))
        if (unavailable) rows.push(h('div', { className: 'gsp-err', key: 'unavailable' },
          plan.message || fmt(t, 'busy.previewFailed')))
        rows.push(h('div', { className: 'gsp-err', key: 'why' }, fmt(t, 'rollback.risk')))
        rows.push(h('div', { className: 'gsp-note', key: 'advice' }, fmt(t, 'rollback.safety')))
      } else if (danger && !sync) {
        rows.push(h('div', { className: 'gsp-err', key: 'why' }, danger.why))
        rows.push(h('div', { className: 'gsp-note', key: 'advice' }, danger.advice))
      }
      if (!danger && !sync && !draft && plan.confirm) rows.push(h('div', { className: 'gsp-note', key: 'confirm' }, plan.confirm))
      if (isStash && plan.paths?.length) rows.push(h('div', { className: 'gsp-note', key: 'pf' },
        fmt(t, 'stash.count', { n: plan.paths.length }), savePaths(plan.paths)))
      else if (!isStash && paths.length > 0) rows.push(h('div', { className: 'gsp-note', key: 'pf' }, fmt(t, 'params.files', { n: paths.length })))
      if (isStash && unavailable && !flow.previewing) rows.push(h('div', { className: 'gsp-err', key: 'stashError' },
        plan.message || fmt(t, 'busy.previewFailed')))

      if (needsSavePlan) {
        rows.push(h('div', { key: 'saveScope', className: 'gsp-note' },
          plan.token ? saveScope(t, plan) : fmt(t, 'safety.unavailable'), savePaths(plan.paths)))
      }
      if (isSave) {
        rows.push(h('div', { className: 'gsp-cats', key: 'cats' },
          h('span', { className: 'gsp-note', style: { fontSize: 11 } }, fmt(t, 'graph.cat.hint')),
          SAVE_CATS.map(c => h('button', {
            className: 'gsp-pill gsp-cat' + (String(input.message || '').indexOf(c.emoji) === 0 ? ' gsp-on' : ''),
            type: 'button', key: c.key,
            onClick: () => {
              const rest = String(input.message || '').replace(CAT_PREFIX_RE, '')
              onInput({ message: String(input.message || '').indexOf(c.emoji) === 0 ? rest : (c.emoji + ' ' + rest).trim() })
            },
          }, fmt(t, c.key)))))
      }

      if (isSave || isStash) {
        rows.push(h('label', { className: 'gsp-param', key: 'msg' },
          tl(t, gitMode, isStash ? 'params.stashMessage' : 'params.message'),
          h('div', { className: 'gsp-msg-row' },
            h('input', {
              className: 'gsp-input', value: input.message || '',
              placeholder: tl(t, gitMode, isStash ? 'params.stashMessage' : 'params.message'),
              onChange: e => onInput({ message: e.target.value }),
            }),
            isSave ? h('button', {
              className: 'gsp-viewbtn', type: 'button',
              disabled: suggesting,
              onClick: () => suggest(false),
              title: fmt(t, 'actions.aiSuggestHint'),
            }, suggesting ? fmt(t, 'common.loading') : fmt(t, 'actions.aiSuggest')) : null,
            isSave ? h('button', {
              className: 'gsp-viewbtn gsp-tone-ai', type: 'button',
              onClick: () => onAgentTask && onAgentTask('smartSave', {}),
              title: fmt(t, 'action.aiMessageHint'),
            }, h(GspIcon, { name: 'sparkles', size: 14 }), tl(t, gitMode, 'action.aiMessage')) : null)),
        isSave && onSaveStyle ? h(CommitStyleQuickBar, {
          key: 'style', t, style: commitStyle, custom: commitStyleCustom, onSaveStyle: saveAndRefreshStyle,
        }) : null)
      }

      if (actionKey === 'branch') {
        rows.push(h('label', { className: 'gsp-param', key: 'bn' },
          tl(t, gitMode, 'params.branchName'),
          h('input', {
            className: 'gsp-input', value: input.branchName || '', placeholder: fmt(t, 'params.branchPh'),
            onChange: e => onInput({ branchName: e.target.value }),
          })))
      }

      if ((actionKey === 'merge' || actionKey === 'branchDelete' || actionKey === 'switchBranch') && branches.length > 0) {
        rows.push(h('label', { className: 'gsp-param', key: 'pick' }, fmt(t, 'params.pickBranch'),
          h('select', {
            className: 'gsp-select',
            style: { width: '100%', maxWidth: '100%' },
            value: input.branchName || '',
            onChange: e => onInput({ branchName: e.target.value }),
          },
            h('option', { value: '' }, fmt(t, 'params.pickBranch')),
            branches.map(b => h('option', { key: b.name, value: b.name }, b.name)))))
      }

      if (actionKey === 'setIdentity') {
        rows.push(h('label', { className: 'gsp-param', key: 'in' }, fmt(t, 'params.identityName'),
          h('input', { className: 'gsp-input', value: input.name || '', onChange: e => onInput({ name: e.target.value }) })))
        rows.push(h('label', { className: 'gsp-param', key: 'ie' }, fmt(t, 'params.identityEmail'),
          h('input', { className: 'gsp-input', value: input.email || '', onChange: e => onInput({ email: e.target.value }) })))
      }

      if (actionKey === 'setRemote') {
        rows.push(h('label', { className: 'gsp-param', key: 'ru' }, fmt(t, 'config.remoteUrl'),
          h('input', { className: 'gsp-input', value: input.url || '', placeholder: 'https://github.com/you/repo.git', onChange: e => onInput({ url: e.target.value }) })))
        rows.push(h(RemoteGuide, { key: 'ru-guide', t, api2 }))
      }

      if (sync) {
        rows.push(h('label', { className: 'gsp-param', key: 'target' }, fmt(t, 'sync.target'),
          h('input', { className: 'gsp-input', value: input.branchName ?? target?.branchName ?? '',
            disabled: flow.busy, onChange: e => onInput({ branchName: e.target.value }) })))
        rows.push(h('div', { className: 'gsp-param', key: 'force' },
          h('label', { className: 'gsp-opt' },
            h('input', {
              type: 'checkbox',
              checked: !!input.force,
              disabled: flow.busy,
              onChange: e => onInput({ force: e.target.checked }),
            }),
            h('span', null, fmt(t, 'params.force')))))
        if (flow.previewing) rows.push(h('div', { className: 'gsp-note', key: 'wait', role: 'status' }, fmt(t, 'busy.plan')))
        else if (unavailable) rows.push(h('div', { className: 'gsp-err', role: 'alert', key: 'fail' },
          fmt(t, plan.error === 'invalid-branch-name' ? 'branch.invalidName' : 'sync.failed'),
          h('button', { className: 'gsp-btn gsp-small', onClick: () => onInput({}) }, fmt(t, 'busy.retryPreview'))))
        else {
          rows.push(h('div', { className: 'gsp-note', key: 'ref' },
            target.source, ' → ', target.remote, ' · ', target.ref))
          if (input.force) {
            rows.push(h('div', { className: 'gsp-err', key: 'risk' }, fmt(t, 'sync.risk')),
              h('div', { className: 'gsp-note', key: 'expected' }, target.expectedOid
                ? fmt(t, 'sync.expected', { oid: target.expectedOid }) : fmt(t, 'sync.absent'), ' → ', target.head))
          } else {
            if (plan.steps?.length > 1) rows.push(h('div', { className: 'gsp-note', key: 'rebase' }, fmt(t, 'sync.rebase')))
            if (plan.firstPublish) rows.push(h('div', { className: 'gsp-note', key: 'link' }, fmt(t, 'sync.publish')))
          }
        }
      }

      const invalidBranch = isBranch && plan.error === 'invalid-branch-name'
      if (invalidBranch) {
        rows.push(h('div', { className: 'gsp-err', role: 'alert', key: 'badBranch' },
          fmt(t, 'branch.invalidName'), plan.message ? '\n' + plan.message : null))
      } else if (missing.length > 0) {
        rows.push(h('div', { className: 'gsp-note', key: 'miss' }, fmt(t, 'confirm.needInfo', { what: missing.join(' / ') })))
      }

      if (!invalidBranch) rows.push(h('button', {
        className: 'gsp-viewbtn', key: 'scripts',
        onClick: () => setShowScripts(s => !s),
      }, fmt(t, showScripts ? 'confirm.scriptsHide' : 'confirm.scriptsShow')))

      if (showScripts && !invalidBranch) {
        rows.push(h('div', { className: 'gsp-term', key: 'preview' },
          h('div', { className: 'gsp-note' }, fmt(t, 'confirm.scriptsTitle')),
          (plan.scripts || []).length > 0
            ? plan.scripts.map((s, i) => h('pre', { className: 'gsp-term-cmd', key: i }, '$ ' +
              (actionKey === 'save' && s.startsWith('git commit -m ') && input.message?.trim()
                ? 'git commit -m ' + JSON.stringify(input.message.trim()) : rollbackStep(t, plan, s))))
            : h('div', { className: 'gsp-note' }, fmt(t, 'common.loading')),
          flow.tutor && !sync && !draft && !isStash && !rollback ? h('div', { className: 'gsp-note' },
            actionKey === 'save' ? fmt(t, 'safety.tutor') : fmt(t, 'confirm.tutor') + '：' + flow.tutor.cmd + ' — ' + flow.tutor.teach) : null))
      }

      rows.push(h('div', { className: 'gsp-card-actions', key: 'acts' },
        h('button', { className: 'gsp-btn gsp-ghost', disabled: flow.busy, onClick: onCancel }, fmt(t, 'confirm.cancel')),
        h('button', {
          className: 'gsp-btn gsp-go',
          disabled: !!(flow.busy || flow.previewing || unavailable || missing.length > 0 || invalidBranch),
          onClick: onConfirm,
          'aria-busy': !!(flow.busy || flow.previewing),
        }, flow.busy ? fmt(t, executionLabel(flow.afterRemote?.actionKey || actionKey))
          : flow.afterRemote ? fmt(t, flow.afterRemote.actionKey === 'push' ? 'remote.bindAndPush' : 'remote.bindAndSync')
          : flow.previewing ? fmt(t, 'busy.plan') : confirmLabel || fmt(t, 'confirm.execute'))))

      return h('div', { className: 'gsp-actioncard gsp-attn' + (danger ? ' gsp-danger' : '') }, rows)
    }

    // ── drafts (stash) box ─────────────────────────────────────────────────────
    /** 草稿箱空状态的小演示：改动收进箱子 → 项目恢复原样 → 再放回来。纯 SVG + CSS，跟随主题。*/
    function StashIntroAnim({ t }) {
      const label = fmt(t, 'stash.anim.aria')
      const chipStyle = (tx, ty) => ({ '--sa-tx': tx + 'px', '--sa-ty': ty + 'px' })
      return h('svg', {
        className: 'gsp-stash-intro',
        viewBox: '0 0 240 84',
        width: 240,
        height: 84,
        role: 'img',
        'aria-label': label,
      },
        h('title', null, label),
        h('text', { className: 'gsp-sa-cap', x: 48, y: 9 }, fmt(t, 'stash.anim.project')),
        h('text', { className: 'gsp-sa-cap', x: 192, y: 9 }, fmt(t, 'stash.anim.drafts')),
        // 当前项目：一个窗口，带着两块“改动”
        h('rect', { x: 16, y: 14, width: 64, height: 44, rx: 7, fill: 'var(--gsp-surface)', stroke: 'var(--gsp-border2)' }),
        h('line', { x1: 16, y1: 24, x2: 80, y2: 24, stroke: 'var(--gsp-border)' }),
        h('circle', { cx: 22, cy: 19, r: 1.4, fill: 'var(--gsp-text3)' }),
        h('circle', { cx: 27, cy: 19, r: 1.4, fill: 'var(--gsp-text3)' }),
        h('circle', { cx: 32, cy: 19, r: 1.4, fill: 'var(--gsp-text3)' }),
        // 干净后的对勾
        h('g', { className: 'gsp-sa-check' },
          h('circle', { cx: 80, cy: 15, r: 7.5, fill: 'var(--gsp-success)' }),
          h('path', { d: 'M76.6 15.2l2.4 2.4 4.6-4.8', fill: 'none', stroke: 'var(--gsp-bg)', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })),
        // 草稿箱：盖 + 箱体 + 提手
        h('rect', { x: 158, y: 30, width: 68, height: 33, rx: 6, fill: 'var(--gsp-surface)', stroke: 'var(--gsp-border2)' }),
        h('rect', { x: 152, y: 19, width: 80, height: 11, rx: 5, fill: 'var(--gsp-elevated)', stroke: 'var(--gsp-border2)' }),
        h('rect', { x: 184, y: 23, width: 16, height: 3, rx: 1.5, fill: 'var(--gsp-text3)' }),
        // 色块放在箱子之后，收起时可见地停在箱内
        h('rect', { className: 'gsp-sa-chip', x: 28, y: 31, width: 24, height: 7, rx: 3.5, fill: 'var(--gsp-accent)', style: chipStyle(142, 9) }),
        h('rect', { className: 'gsp-sa-chip gsp-sa-chip2', x: 28, y: 42, width: 16, height: 7, rx: 3.5, fill: 'var(--gsp-teal)', style: chipStyle(166, 5) }),
        h('text', { className: 'gsp-sa-status gsp-sa-clean', x: 120, y: 78 }, fmt(t, 'stash.anim.clean')),
        h('text', { className: 'gsp-sa-status gsp-sa-back', x: 120, y: 78 }, fmt(t, 'stash.anim.back')))
    }

    /** 当前工作区里可收进草稿箱的条目（含未跟踪目录，保持 git 的路径语义）。*/
    function stashChangedEntries(snap) {
      return ((snap && snap.entries) || []).filter(e => e && !e.ignored && e.state !== 'clean')
    }

    /** 勾选后的路径；skip 里的是用户主动取消的文件。*/
    function stashPicked(entries, skip) {
      return (entries || []).filter(e => !(skip && skip.has(e.path)))
    }

    /** 全选时走 `git stash push -u` 本身，部分选择才传 pathspec。*/
    function stashInputFor(entries, skip) {
      const picked = stashPicked(entries, skip)
      return picked.length === (entries || []).length ? {} : { paths: picked.map(e => e.path) }
    }

    /** 草稿箱的“选文件”区：默认全选，一键全选/取消，按勾选路径收起。*/
    function StashComposer({ t, gitMode, snap, onStash }) {
      const [skip, setSkip] = useState(() => new Set())
      const entries = stashChangedEntries(snap)
      const pathsKey = entries.map(e => e.path).join('\n')
      // 收起成功后文件清单会变；清掉旧的勾选状态，避免同名文件下次默认不勾。
      useEffect(() => { setSkip(new Set()) }, [pathsKey])
      const title = h('div', { className: 'gsp-stash-pick-title gsp-stash-sec-title' }, fmt(t, 'stash.pick.title'))
      if (entries.length === 0) {
        return h('div', { className: 'gsp-stash-pick' },
          title,
          h('p', { className: 'gsp-stash-pick-empty' }, fmt(t, 'stash.pick.empty')))
      }
      const picked = stashPicked(entries, skip)
      const allPicked = picked.length === entries.length
      const toggle = (path) => setSkip(prev => {
        const next = new Set(prev)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
      })
      const toggleAll = () => setSkip(allPicked ? new Set(entries.map(e => e.path)) : new Set())
      const submit = () => {
        if (picked.length === 0) return
        onStash(stashInputFor(entries, skip))
      }
      return h('div', { className: 'gsp-stash-pick' },
        title,
        h('div', { className: 'gsp-stash-pick-head' },
          h('label', { className: 'gsp-stash-all' },
            h('input', {
              type: 'checkbox', className: 'gsp-check', checked: allPicked,
              ref: el => { if (el) el.indeterminate = picked.length > 0 && !allPicked },
              onChange: toggleAll,
            }),
            h('span', null, fmt(t, 'stash.pick.all'))),
          h('span', { className: 'gsp-stash-pick-count' },
            fmt(t, 'stash.pick.count', { n: picked.length, m: entries.length })),
          h('button', {
            className: 'gsp-btn gsp-go gsp-small',
            disabled: picked.length === 0,
            onClick: submit,
          }, fmt(t, 'stash.pick.submit', { n: picked.length }))),
        h('div', { className: 'gsp-stash-pick-list' }, entries.map(e => {
          const st = snap && snap.stats && snap.stats.byPath && snap.stats.byPath[e.path]
          return h('label', { className: 'gsp-stash-file', key: e.path, title: e.path },
            h('input', {
              type: 'checkbox', className: 'gsp-check', checked: !skip.has(e.path),
              onChange: () => toggle(e.path),
            }),
            h(StatusBadge, { state: e.state, t, gitMode }),
            h('span', { className: 'gsp-stash-file-path' }, e.path + (e.dir ? '/' : '')),
            st && st.adds > 0 ? h('span', { className: 'gsp-stat gsp-add' }, '+' + st.adds) : null,
            st && st.dels > 0 ? h('span', { className: 'gsp-stat gsp-del' }, '-' + st.dels) : null)
        })),
        h('p', { className: 'gsp-stash-pick-note' }, fmt(t, 'stash.pick.note')))
    }

    /** 草稿箱常驻导览：说明 + 动画 + 选文件收起。列表里已有草稿时也不收起。*/
    function StashGuide({ t, gitMode, snap, onStash }) {
      return h('div', { className: 'gsp-stash-guide' },
        h('p', { className: 'gsp-stash-lead' }, fmt(t, 'stash.hint')),
        h(StashIntroAnim, { t }),
        h(StashComposer, { t, gitMode, snap, onStash }))
    }

    const STASH_PAGE_SIZE = 30

    function stashStats(t, count, adds, dels) {
      return fmt(t, count === 1 ? 'stash.file' : 'stash.files', { n: count }) + ' +' + adds + ' -' + dels
    }

    function stashInput({ ref, oid, subject, stashId }) {
      return { ref, oid, subject, ...(stashId && { stashId }) }
    }

    /** 草稿清单：空列表也保留标题和空提示，跟“可收起的改动”明确分开。*/
    function StashDrafts({ t, gitMode, items, busy, onPreview, onRun, limit = STASH_PAGE_SIZE, onMore }) {
      const list = Array.isArray(items) ? items : []
      return h('section', { className: 'gsp-stash-drafts' },
        h('div', { className: 'gsp-stash-list-head' },
          h('div', { className: 'gsp-stash-list-title gsp-stash-sec-title' }, fmt(t, 'stash.list.title')),
          list.length > 0
            ? h('span', { className: 'gsp-stash-list-count' }, fmt(t, 'stash.list.count', { n: list.length }))
            : null),
        !Array.isArray(items)
          ? h('div', { className: 'gsp-loading' }, fmt(t, 'common.loading'))
          : list.length === 0
            ? h('p', { className: 'gsp-stash-list-empty' }, fmt(t, 'stash.list.empty'))
            : h('div', null, list.slice(0, limit).map(it => h('div', { className: 'gsp-stash-item', key: it.ref + it.oid },
              h('span', { className: 'gsp-stash-ref', title: it.oid }, it.ref, it.oid && ' · ' + it.oid.slice(0, 12)),
              h('span', { className: 'gsp-stash-subj', title: it.subject }, it.subject || fmt(t, 'stash.title')),
              it.staged ? h('span', { className: 'gsp-stash-meta' }, fmt(t, 'stash.staged', { n: it.staged })) : null,
              h('span', { className: 'gsp-stash-meta' },
                Number.isInteger(it.files) ? stashStats(t, it.files, it.adds || 0, it.dels || 0) + ' · ' : '', shortDate(it.date)),
              h('button', { className: 'gsp-btn gsp-small', onClick: () => onPreview(it.ref, it.oid, it.subject, it.stashId) }, tl(t, gitMode, 'stash.preview')),
              it.staged && !it.dropOnly ? h('div', { className: 'gsp-note' }, fmt(t, 'stash.popRisk')) : null,
              it.dropOnly ? h('div', { className: 'gsp-note' }, fmt(t, 'stash.kept'))
                : h('button', { className: 'gsp-btn gsp-small', disabled: busy === 'stashPop', onClick: () => onRun('stashPop', stashInput(it)) }, tl(t, gitMode, 'stash.pop')),
              it.dropOnly ? null : h('button', { className: 'gsp-btn gsp-small', onClick: () => onRun('stashApply', stashInput(it)) }, tl(t, gitMode, 'stash.apply')),
              h('button', { className: 'gsp-btn gsp-small gsp-act gsp-risk', onClick: () => onRun('stashDrop', stashInput(it)) }, tl(t, gitMode, 'stash.drop'))))),
        list.length > limit ? h('button', { type: 'button', className: 'gsp-btn gsp-stash-more', onClick: onMore },
          tl(t, gitMode, 'stash.list.more')) : null)
    }

    function StashPanel({ t, gitMode, api2, snap, refreshKey, onStart }) {
      const [items, setItems] = useState(null)
      const [limit, setLimit] = useState(STASH_PAGE_SIZE)
      const listRef = useRef(null)
      const listScroll = useRef(0)
      const [loadError, setLoadError] = useState('')
      const loadSequence = useRef(0)
      const [detail, setDetail] = useState(null)
      const [busy, setBusy] = useState('')
      const load = useCallback(async () => {
        const request = ++loadSequence.current
        const out = await api2('stashList')
        if (request !== loadSequence.current) return
        const list = out?.stashes
        if (!out?.ok || list?.error || !Array.isArray(list?.items)) {
          setLoadError(list?.plain || out?.message || out?.error?.message || true)
          setItems(null)
          return
        }
        setLoadError(list.warning || '')
        setItems(list.items)
      }, [api2])
      useEffect(() => { load() }, [load, refreshKey, snap])
      useEffect(() => {
        if (!detail && listRef.current) listRef.current.scrollTop = listScroll.current
      }, [detail])

      async function preview(ref, oid, subject, stashId) {
        listScroll.current = listRef.current?.scrollTop || 0
        const pending = { ref, loading: true }
        setDetail(pending)
        const out = await api2('stashDetail', { ref, oid, subject, stashId })
        if (out?.detail?.error === 'stale-stash') load()
        const error = out?.ok && out.detail && !out.detail.error ? ''
          : out?.detail?.error === 'stale-stash' ? fmt(t, 'stash.stale')
          : out?.detail?.plain || out?.message || out?.error?.message || fmt(t, 'stash.list.failed')
        setDetail(current => current === pending ? { ref, error, detail: out?.detail } : current)
      }

      if (detail) {
        const d = detail.detail || {}
        const hunks = new Map()
        for (const hunk of d.hunks || []) {
          if (!hunks.has(hunk.path)) hunks.set(hunk.path, [])
          hunks.get(hunk.path).push(hunk)
        }
        const stale = d.oid && items && !items.some(it => it.ref === d.ref && it.oid === d.oid && it.subject === d.subject && it.stashId === d.stashId)
        return h('div', { className: 'gsp-body' },
          h('div', { className: 'gsp-diff-head' },
            h('button', { className: 'gsp-btn', onClick: () => { setDetail(null); load() } }, h(GspIcon, { name: 'arrow', direction: 'left', size: 14 }), fmt(t, 'stash.back')),
            h('span', { className: 'gsp-diff-path' }, detail.ref)),
          stale ? h('div', { className: 'gsp-err', role: 'alert' }, fmt(t, 'stash.stale')) : null,
          d.oid ? h('div', { className: 'gsp-note gsp-stash-target' }, d.subject, ' · ', d.oid, '\n', fmt(t, 'stash.scope')) : null,
          d.indexFiles?.length ? h('div', { className: 'gsp-note gsp-stash-target' },
            fmt(t, 'stash.staged', { n: d.indexFiles.length }), '\n', fmt(t, 'stash.index'),
            d.indexFiles.map(file => h('div', { key: file.path }, file.path)),
            d.indexHunks?.length ? h(DiffLines, { hunks: d.indexHunks }) : null,
            fmt(t, 'stash.restoreBoth'), '\n', fmt(t, 'stash.popRisk')) : null,
          d.files?.length && d.indexFiles?.length ? h('div', { className: 'gsp-note' }, fmt(t, 'stash.work')) : null,
          d.files?.length ? h('div', { className: 'gsp-note' }, stashStats(t, d.files.length,
            d.files.reduce((n, f) => n + (f.adds || 0), 0), d.files.reduce((n, f) => n + (f.dels || 0), 0))) : null,
          !detail.loading && d.files && d.files.length > 0
            ? d.files.map(f => h('section', { key: f.path },
              h('div', { className: 'gsp-hist-file' },
                h('span', { className: 'gsp-stat gsp-add' }, f.binary ? '·bin' : '+' + (f.adds || 0)),
                h('span', { className: 'gsp-stat gsp-del' }, f.binary ? '     ' : '-' + (f.dels || 0)),
                h('span', { className: 'gsp-dots2', title: f.path }, f.path)),
              hunks.has(f.path) ? h(DiffLines, { hunks: hunks.get(f.path) }) : null))
            : null,
          detail.error ? h('div', { className: 'gsp-err', role: 'alert' }, detail.error)
          : detail.loading
            ? h('div', { className: 'gsp-loading' }, fmt(t, 'stash.loading'))
            : d.files?.length || d.indexFiles?.length ? null : h('div', { className: 'gsp-note' }, fmt(t, 'diff.empty')))
      }

      const guide = h(StashGuide, { t, gitMode, snap, onStash: input => onStart('stash', input) })
      const run = async (actionKey, input) => {
        setBusy(actionKey)
        await onStart(actionKey, input)
        setBusy('')
      }

      return h('div', { className: 'gsp-body', ref: listRef },
        h('h4', { className: 'gsp-sec-h' }, tl(t, gitMode, 'stash.title')),
        guide,
        loadError ? h('div', { className: 'gsp-err', role: 'alert' },
          fmt(t, 'stash.list.failed'), typeof loadError === 'string' ? ' ' + loadError : '',
          h('button', { type: 'button', className: 'gsp-btn gsp-small', onClick: load }, fmt(t, 'common.retry'))) : null,
        !loadError || items ? h(StashDrafts, { t, gitMode, items, busy, limit,
          onMore: () => setLimit(n => n + STASH_PAGE_SIZE), onPreview: preview, onRun: run }) : null)
    }

    function recoveryLabel(t, point) {
      return point?.source === 'agent' && point.label === 'AI 改码前自动保护点'
        ? fmt(t, 'recovery.beforeAI') : point?.label || ''
    }

    /** 恢复点面板：列出安全回退点，可看内容、一键找回。*/
    function RecoveryPanel({ api2, t, gitMode, onMutated, refreshKey }) {
      const [list, setList] = useState(null)
      const [busyId, setBusyId] = useState('')
      const [detail, setDetail] = useState(null)
      const [notice, setNotice] = useState(null)
      const [loadError, setLoadError] = useState('')
      const loadSequence = useRef(0)
      const writing = useRef(false)
      const load = useCallback(async () => {
        const request = ++loadSequence.current
        const out = await api2('recoveries')
        if (request !== loadSequence.current) return
        if (!out?.ok || !Array.isArray(out.list)) {
          setLoadError(out?.message || out?.reason || out?.error?.message || out?.error || true)
          return
        }
        setLoadError('')
        setList(out.list)
      }, [api2])
      useEffect(() => { load() }, [load, refreshKey])
      const writeRecovery = async id => {
        if (writing.current) return
        writing.current = true
        setBusyId(id || 'checkpoint')
        setNotice(null)
        try {
          const out = id ? await api2('restoreRecovery', { id })
            : await api2('checkpoint', { label: fmt(t, 'recovery.manual') })
          if (out?.ok && !id && out.reason === 'nothing-to-save') {
            setNotice({ text: fmt(t, 'common.noChanges') })
            return
          }
          if (!out?.ok || (!id && !out.recovery?.id)) {
            const reason = out?.applied?.reason || out?.reason || out?.message || out?.error?.message || out?.error
            const state = String(reason).match(/\b(MERGE_HEAD|REBASE_HEAD|rebase-merge|rebase-apply|CHERRY_PICK_HEAD|REVERT_HEAD)\b/)
            const text = state ? fmt(t, 'recovery.inProgress', { state: state[1] })
              : [fmt(t, 'result.failed'), reason, out?.applied?.hint,
                out?.applied?.stage === 'prune' && retainedNotice(t, { writeback: out.applied.writeback })].filter(Boolean).join(' · ')
            // A missing response may still have created a reference. Recheck before repeating the write.
            setNotice(missingReceipt(out) ? { text: fmt(t, 'busy.network'), check: true, error: true }
              : { text, retry: !id, error: true })
            if (out?.applied?.cleanup || out?.applied?.writeback) {
              onMutated()
              await load()
            }
            return
          }
          if (id) {
            const text = retainedNotice(t, out.applied)
            if (text) setNotice({ text })
            onMutated()
          }
          else setList(prev => [...(prev || []).filter(r => r.id !== out.recovery.id), out.recovery])
          await load()
        } finally {
          writing.current = false
          setBusyId('')
        }
      }
      const showDetail = async (id) => {
        if (detail && detail.id === id) { setDetail(null); return }
        setDetail({ id, loading: true })
        const out = await api2('recoveryDetail', { id })
        setDetail({ id, loading: false, detail: (out && out.detail) || null })
      }
      return h('div', { className: 'gsp-body gsp-hist' },
        h('div', { className: 'gsp-vault-head' },
          h('h4', { className: 'gsp-sec-h' }, tl(t, gitMode, 'recovery.title')),
          h('button', { type: 'button', className: 'gsp-text-btn', disabled: !!busyId, onClick: () => writeRecovery() },
            h(GspIcon, { name: 'plus', size: 14 }), fmt(t, busyId === 'checkpoint' ? 'busy.save' : 'home.recovery.add'))),
        notice ? h('div', { className: notice.error ? 'gsp-err' : 'gsp-note', role: notice.error ? 'alert' : 'status' },
          notice.text, notice.retry || notice.check ? h('button', { type: 'button', className: 'gsp-btn gsp-small',
            onClick: notice.check ? () => { setNotice(null); return load() } : () => writeRecovery() },
            fmt(t, notice.check ? 'busy.check' : 'result.retry')) : null) : null,
        loadError ? h('div', { className: 'gsp-err', role: 'alert' },
          fmt(t, 'recovery.loadingFailed'), typeof loadError === 'string' ? ' ' + loadError : '',
          h('button', { type: 'button', className: 'gsp-btn gsp-small', onClick: load }, fmt(t, 'result.retry'))) : null,
        !list ? (loadError ? null : h('div', { className: 'gsp-loading' }, fmt(t, 'common.loading')))
          : !list.length ? h('div', { className: 'gsp-empty' }, fmt(t, 'recovery.empty'))
          : list.slice().reverse().map(r => h('div', { className: 'gsp-hist-item', key: r.id },
          h('div', { className: 'gsp-hist-row' },
            h(GspIcon, { name: 'recovery', className: 'gsp-recovery-icon' }),
            h('span', { className: 'gsp-hist-subj' }, recoveryLabel(t, r) || tl(t, gitMode, 'recovery.title')),
            h('span', { className: 'gsp-pill gsp-src' + (r.source === 'agent' ? ' gsp-src-agent' : '') },
              fmt(t, 'recovery.source.' + (r.source === 'agent' ? 'agent' : r.source === 'auto' ? 'auto' : 'manual'))),
            h('span', { className: 'gsp-hist-meta' },
              [r.kind === 'stash' && fmt(t, 'recovery.legacy'),
                r.createdAt && fmt(t, 'recovery.at', { time: shortDate(r.createdAt) })].filter(Boolean).join(' · '))),
          h('div', { className: 'gsp-hist-detail' },
            r.format === undefined ? h('div', { className: 'gsp-note' }, fmt(t, 'recovery.legacyBytes')) : null,
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              h('button', { className: 'gsp-btn gsp-go', disabled: !!busyId, onClick: () => writeRecovery(r.id) },
                busyId === r.id ? fmt(t, 'recovery.restoring') : fmt(t, 'recovery.restore')),
              h('button', { className: 'gsp-btn gsp-small', onClick: () => showDetail(r.id) }, fmt(t, 'recovery.detail'))),
            detail && detail.id === r.id
              ? (detail.loading
                ? h('div', { className: 'gsp-note' }, fmt(t, 'recovery.detailLoading'))
                : (detail.detail && detail.detail.files
                  ? h('div', { style: { marginTop: 6 } },
                    h('div', { className: 'gsp-note' }, fmt(t, 'recovery.files', { n: detail.detail.summary ? detail.detail.summary.files : detail.detail.files.length }) + ' +' + ((detail.detail.summary && detail.detail.summary.adds) || 0) + ' -' + ((detail.detail.summary && detail.detail.summary.dels) || 0)),
                    detail.detail.files.map(f => h('div', { className: 'gsp-hist-file', key: f.path },
                      h('span', { className: 'gsp-stat gsp-add' }, '+' + (f.adds || 0)),
                      h('span', { className: 'gsp-stat gsp-del' }, '-' + (f.dels || 0)),
                      h('span', { className: 'gsp-dots2' }, f.path))))
                  : h('div', { className: 'gsp-note' }, (detail.detail && detail.detail.plain) || fmt(t, 'recovery.empty'))))
              : null))))
    }

    // ── not-a-repo guide ───────────────────────────────────────────────────────
    // 子目录仓库选择器：列出当前目录的子目录、标出哪些是仓库，可下钻/选中/就地初始化。
    function RepoPicker({ t, api2, onDone, compact }) {
      const [b, setB] = useState(null)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [pathInput, setPathInput] = useState('')
      // 被点中的目录（普通目录需要再点底部按钮；仓库目录点了就直接切换）
      const [sel, setSel] = useState(null)

      const load = useCallback((dir) => {
        setBusy(true)
        api2('browse', dir ? { dir } : {}).then(out => {
          setBusy(false)
          if (out && out.ok) {
            setB(out)
            setPathInput(out.dir || '')
            setErr('')
          } else {
            setErr((out && (out.message || out.error)) || fmt(t, 'common.failed'))
          }
        })
      }, [api2, t])

      useEffect(() => { load('') }, [])

      const goPath = async (raw) => {
        const cleaned = String(raw ?? pathInput).trim().replace(/^["']|["']$/g, '')
        if (!cleaned) return
        setBusy(true)
        setErr('')
        const out = await api2('browse', { dir: cleaned })
        if (!out || !out.ok) {
          setBusy(false)
          setErr((out && (out.message || out.error)) || fmt(t, 'common.failed'))
          return
        }
        if (out.isRepo) {
          const picked = await api2('selectRepo', { dir: out.dir })
          setBusy(false)
          if (picked?.superseded) return
          if (picked && picked.ok) {
            if (onDone) onDone(picked)
            return
          }
          setErr(readFailure(picked).message || fmt(t, 'common.failed'))
          return
        }
        setBusy(false)
        setSel(null)
        setB(out)
        setPathInput(out.dir || cleaned)
      }

      const currentLine = b ? h('div', { className: 'gsp-dir-cur', title: b.selected || b.root },
        h('span', { className: 'gsp-dir-cur-label' }, fmt(t, 'dir.managing') + '：'),
        h('span', { className: 'gsp-dir-cur-value' }, b.selected || b.root)) : null

      const pathBar = h('form', {
        style: { display: 'flex', gap: '6px', margin: '6px 0' },
        onSubmit: e => { e.preventDefault(); void goPath(pathInput) },
      },
        h('input', {
          className: 'gsp-input',
          style: { flex: 1, minWidth: 0, fontSize: '12px', padding: '5px 8px' },
          type: 'text',
          value: pathInput,
          disabled: busy,
          placeholder: '输入或粘贴仓库路径，如 E:\\my-project',
          onChange: e => setPathInput(e.target.value),
        }),
        h('button', {
          className: 'gsp-btn gsp-small',
          type: 'submit',
          disabled: busy || !pathInput.trim(),
        }, '前往'))

      const quickList = (b && Array.isArray(b.quickRepos) && b.quickRepos.length > 0)
        ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', margin: '4px 0 6px' } },
          b.quickRepos.map(q => h('button', {
            key: q.path,
            type: 'button',
            className: 'gsp-btn gsp-ghost gsp-small',
            title: q.path,
            disabled: busy,
            style: { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            onClick: () => { if (q.isRepo) void action('select', q.path); else load(q.path) },
          }, (q.isRepo ? '📁 ' : '📂 ') + q.name)))
        : null

      const crumbs = (b && b.dir)
        ? h('span', { className: 'gsp-dir-crumb', title: b.dir }, b.dir)
        : h('span', { className: 'gsp-dir-crumb' }, fmt(t, 'dir.root'))

      const action = async (kind, dir) => {
        const target = dir || (sel && sel.dir) || (b && b.dir)
        if (!target) return
        setBusy(true)
        setErr('')
        const out = kind === 'init'
          ? await api2('initRepo', { dir: target })
          : await api2('selectRepo', { dir: target })
        setBusy(false)
        if (out?.superseded) return
        if (out && out.ok) {
          if (onDone) onDone(out)
        } else {
          setErr(readFailure(out).message || fmt(t, 'common.failed'))
        }
      }

      const rows = b ? b.dirs.map(d => {
        const picked = !!(sel && sel.dir === d.path)
        return h('div', {
          key: d.path,
          className: 'gsp-dir-row' + (d.isRepo ? ' gsp-is-repo' : '') + (picked ? ' gsp-sel' : ''),
          title: d.path,
        },
        h('button', {
          className: 'gsp-dir-main',
          type: 'button',
          disabled: busy,
          // 已经是仓库 → 立刻切过去；普通目录 → 选中它，底部按钮在该目录开启版本保护
          onClick: () => {
            if (d.isRepo) {
              setSel({ dir: d.path, isRepo: true })
              action('select', d.path)
            } else {
              // 普通目录：点一下就是进去看看（而不是"选中但什么都不发生"）。
              setSel(null)
              load(d.path)
            }
          },
        },
        h(GspIcon, { name: 'folder', className: 'gsp-dir-icon' }),
        h('span', { className: 'gsp-dir-name' }, d.name),
        d.isRepo ? h('span', { className: 'gsp-pill gsp-repo' }, fmt(t, 'dir.repo')) : null),
        h('button', {
          className: 'gsp-dir-enter',
          type: 'button',
          title: fmt(t, 'dir.enter'),
          disabled: busy,
          onClick: () => { setSel(null); load(d.path) },
        }, fmt(t, 'dir.enter')))
      }) : null

      const baseName = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || ''
      const target = sel || (b ? { dir: b.dir, isRepo: b.isRepo } : null)
      const canGoRoot = !!(b && b.root && b.dir && b.dir !== b.root)
      const footer = !b ? null : h('div', { className: 'gsp-dir-actions' },
        canGoRoot ? h('button', {
          className: 'gsp-btn gsp-ghost gsp-small',
          disabled: busy,
          onClick: () => action('select', b.root),
        }, fmt(t, 'dir.rootBack')) : null,
        sel ? h('button', {
          className: 'gsp-btn gsp-ghost gsp-small',
          disabled: busy,
          onClick: () => setSel(null),
        }, fmt(t, 'dir.clearSel')) : null,
        h('button', {
          className: 'gsp-btn gsp-go',
          disabled: busy || !target,
          onClick: () => action(target && target.isRepo ? 'select' : 'init', target && target.dir),
        }, target && target.isRepo ? fmt(t, 'dir.use') : fmt(t, 'dir.initHereName', { name: baseName(target.dir) })))

      return h('div', { className: 'gsp-dirpick' + (compact ? ' gsp-dirpick-compact' : '') },
        h('div', { className: 'gsp-dir-head' },
          h('strong', null, fmt(t, 'dir.title')),
          h('span', { style: { flex: 1 } }),
          b && b.parent
            ? h('button', { className: 'gsp-btn gsp-mini-btn', onClick: () => load(b.parent) }, h(GspIcon, { name: 'arrow', direction: 'up', size: 14 }), fmt(t, 'dir.up'))
            : null),
        currentLine,
        pathBar,
        quickList,
        h('p', { className: 'gsp-dir-hint' }, b && b.isRepo ? fmt(t, 'dir.current') + '：' + (b.rel.length ? b.rel.join('/') : (b.dir || fmt(t, 'dir.root'))) : fmt(t, 'dir.hint')),
        crumbs,
        err ? h('div', { className: 'gsp-err' }, err) : null,
        b && !b.isRepo ? h('div', { className: 'gsp-dir-note' }, fmt(t, 'dir.notRepo')) : null,
        b && b.repos && b.repos.length ? h('div', { className: 'gsp-dir-note gsp-dir-found' }, fmt(t, 'dir.found', { n: b.repos.length })) : null,
        h('div', { className: 'gsp-dir-list' }, busy && !b ? h('div', { className: 'gsp-loading' }, fmt(t, 'dir.loading')) : (rows && rows.length ? rows : h('div', { className: 'gsp-dir-note' }, fmt(t, 'dir.empty')))),
        h('div', { className: 'gsp-dir-foot' }, footer))

    }

    function NotRepoGuide({ t, api2, refresh, apply }) {
      return h('div', { className: 'gsp-empty gsp-init' },
        h('h4', null, fmt(t, 'common.notRepoTitle')),
        h('p', null, fmt(t, 'common.notRepoBody')),
        h(RepoPicker, {
          t,
          api2,
          onDone: (out) => {
            if (apply && out && out.snapshot) apply(out)
            else refresh()
          },
        }))
    }

    // ── main panel ─────────────────────────────────────────────────────────────
    // ── 工作台与详情视图 ────────────────────────────────────────────────────────
    function repoShortPath(p) {
      const parts = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean)
      return parts.length <= 2 ? parts.join('/') : parts.slice(-2).join('/')
    }

    function recoveryClock(value) {
      const ms = Number(value) || 0
      if (!ms) return ''
      try { return new Date(ms).toLocaleString() } catch { return '' }
    }

    function ProtectionStatus({ t, protection }) {
      const status = protection?.status
      if (!status || status === 'protected') return null
      return h('div', { role: 'status', className: status === 'failed' ? 'gsp-err' : 'gsp-note',
        style: { overflowWrap: 'anywhere' } }, fmt(t, 'home.guard.' + status, { reason: protection.reason || '' }))
    }

    function AgentGuard({ t, recovery, summary, onRestore, open, onOpenChange, onSummarize }) {
      const label = recoveryLabel(t, recovery)
      const when = recoveryClock(recovery && recovery.createdAt)
      if (!recovery) return null
      if (open) {
        return h('div', { className: 'gsp-guard-confirm gsp-attn' },
          h('div', { className: 'gsp-guard-title' }, fmt(t, 'home.guard.confirmTitle')),
          h('div', { className: 'gsp-guard-x' }, fmt(t, 'home.guard.confirmBody', { label }) + (when ? ' · ' + when : '')),
          h('div', { className: 'gsp-guard-safe' }, fmt(t, 'home.guard.safe')),
          h('div', { className: 'gsp-guard-actions' },
            h('button', {
              className: 'gsp-btn gsp-small gsp-tone-warn',
              onClick: () => { onOpenChange(false); onRestore && onRestore(recovery) },
            }, fmt(t, 'home.guard.confirm')),
            h('button', { className: 'gsp-btn gsp-small', autoFocus: true, onClick: () => onOpenChange(false) }, fmt(t, 'home.guard.cancel'))))
      }
      return h('div', { className: 'gsp-guard' },
        h('span', { className: 'gsp-guard-x', title: fmt(t, 'home.guard.title', { time: when }) },
          h(GspIcon, { name: 'shield', size: 14 }), ' ', fmt(t, summary?.untrackedDirs ? 'bench.guardItems' : 'bench.guard', { n: summary?.changed || 0 })),
        h('div', { className: 'gsp-guard-actions' },
          h('button', { className: 'gsp-text-btn', type: 'button', onClick: () => onOpenChange(true) },
            h(GspIcon, { name: 'undo', size: 12 }), fmt(t, 'bench.undo')),
          onSummarize ? h('button', { className: 'gsp-text-btn', type: 'button', onClick: onSummarize },
            h(GspIcon, { name: 'sparkles', size: 12 }), fmt(t, 'bench.summarize')) : null))
    }

    // 快存、并入、AI 提议复用同一份警告，已暂存或已跟踪项不能靠 .gitignore 排除。
    function SafetyCard({ t, gitMode, safety, busy, error, onIgnore, onForce, onCancel }) {
      const warnings = (safety && Array.isArray(safety.warnings)) ? safety.warnings : []
      if (!warnings.length) return null
      const tracked = warnings.some(w => w.tracked)
      const canIgnore = onIgnore && !tracked
      const categoryOf = w => w.category === 'secret' ? 'safety.secret' : w.category === 'large' ? 'safety.large' : 'safety.junk'
      return h('div', { className: 'gsp-safety gsp-attn', role: 'alert' },
        h('div', { className: 'gsp-rescue-title' }, fmt(t, 'safety.title', { n: warnings.length })),
        h('div', { className: 'gsp-rescue-body' }, fmt(t, tracked ? 'safety.tracked' : 'safety.sub')),
        safety.input?.message ? h('div', { className: 'gsp-note' }, safety.input.message) : null,
        safety.paths?.length ? h('details', null, h('summary', null, saveScope(t, safety)), savePaths(safety.paths)) : null,
        safety.payload?.groups?.map((g, i) => h('details', { key: i },
          h('summary', null, g.message), savePaths(g.paths))),
        h('div', { className: 'gsp-safety-list' }, warnings.map((w, i) => h('div', { className: 'gsp-safety-row', key: String(w.path || '') + i },
          h('span', { className: 'gsp-safety-tag' }, fmt(t, categoryOf(w))),
          h('span', { className: 'gsp-safety-path', title: String(w.path || '') }, String(w.path || '')),
          w.category === 'large' && Number(w.sizeBytes) > 0
            ? h('span', { className: 'gsp-safety-reason' }, fmt(t, 'safety.size', { n: (Number(w.sizeBytes) / (1024 * 1024)).toFixed(1) }))
            : null))),
        error ? h('div', { className: 'gsp-safety-err' }, error) : null,
        h('div', { className: 'gsp-safety-actions' },
          canIgnore ? h('button', { type: 'button', className: 'gsp-btn gsp-small gsp-tone-warn', disabled: !!busy, onClick: onIgnore },
            busy ? fmt(t, 'safety.ignoring') : tl(t, gitMode, 'safety.ignore')) : null,
          h('button', { type: 'button', className: 'gsp-btn gsp-small', disabled: !!busy, onClick: onForce },
            tl(t, gitMode, 'safety.force')),
          h('button', { type: 'button', className: 'gsp-btn gsp-small gsp-btn-view', disabled: !!busy, onClick: onCancel },
            fmt(t, 'safety.cancel'))))
    }

    const RESCUE_MODE = {
      detached: { cls: ' gsp-detached', title: 'home.rescue.detached.title', body: 'home.rescue.detached.body' },
      merging: { cls: '', title: 'home.rescue.merging.title', body: 'home.rescue.merging.body' },
      rebasing: { cls: '', title: 'home.rescue.rebasing.title', body: 'home.rescue.rebasing.body' },
      'cherry-picking': { cls: '', title: 'home.rescue.cherry.title', body: 'home.rescue.cherry.body' },
    }

    /** 异常状态急救条：游离 HEAD / 合并 / 变基 / 拣选中途的脱困入口。 */
    function RescueBar({ t, gitMode, mode, onBranch, onContinue, onAbort, onDiagnose }) {
      const meta = RESCUE_MODE[mode]
      if (!meta) return null
      const midway = mode !== 'detached'
      return h('div', { className: 'gsp-rescue' + meta.cls, role: 'alert' },
        h('div', { className: 'gsp-rescue-title' }, fmt(t, meta.title)),
        h('div', { className: 'gsp-rescue-body' }, fmt(t, meta.body)),
        h('div', { className: 'gsp-rescue-actions' },
          mode === 'detached'
            ? h('button', { type: 'button', className: 'gsp-btn gsp-small gsp-tone-save', onClick: onBranch },
              tl(t, gitMode, 'home.rescue.branch'))
            : h('button', { type: 'button', className: 'gsp-btn gsp-small gsp-tone-save', onClick: onContinue },
              tl(t, gitMode, 'home.rescue.continue')),
          midway ? h('button', { type: 'button', className: 'gsp-btn gsp-small gsp-tone-warn', onClick: onAbort },
            tl(t, gitMode, 'home.rescue.abort')) : null,
          h('button', { type: 'button', className: 'gsp-btn gsp-small gsp-btn-view', onClick: onDiagnose },
            fmt(t, 'home.rescue.diagnose'))))
    }

    // ── 阶段 2：随手问 AI 上下文栏 ─────────────────────────────────────────────
    // 每个页面一组快捷问题；点芯片或自由输入都会带上「当前上下文胶囊」发给 AI。
    const AIBAR_CHIPS = {
      home: ['aibar.chip.home.scope', 'aibar.chip.home.risk', 'aibar.chip.home.commit'],
      files: ['aibar.chip.files.missed', 'aibar.chip.files.risk', 'aibar.chip.files.save'],
      diff: ['aibar.chip.diff.why', 'aibar.chip.diff.risk', 'aibar.chip.diff.test'],
      branches: ['aibar.chip.branches.compare', 'aibar.chip.branches.switchRisk', 'aibar.chip.branches.merge'],
      history: ['aibar.chip.history.explain', 'aibar.chip.history.regression', 'aibar.chip.history.restore'],
    }
    const COMMIT_REFINE_CHIPS = [{ key: 'proposal.refine.merge' }, { key: 'proposal.refine.split' }, { key: 'proposal.refine.tests' }]
    const CONFLICT_REFINE_CHIPS = [{ key: 'proposal.refine.explain', explain: true }, { key: 'proposal.refine.conservative' }]

    function ContextualAiBar({ t, gitMode, view, branch, selectedCount, proposal, onAsk, disabled }) {
      const [text, setText] = useState('')
      const chips = AIBAR_CHIPS[view] || AIBAR_CHIPS.home
      const parts = []
      if (branch) parts.push(branch)
      if (Number(selectedCount) > 0) parts.push(fmt(t, 'aibar.ctx.files', { n: Number(selectedCount) }))
      if (view === 'diff') parts.push(fmt(t, 'aibar.ctx.diff'))
      if (view === 'branches') parts.push(fmt(t, 'aibar.ctx.branches'))
      if (view === 'history') parts.push(fmt(t, 'aibar.ctx.commits'))
      if (proposal) parts.push(fmt(t, 'aibar.ctx.proposal', { n: (proposal.groups || proposal.decisions || []).length || 1 }))
      const canAsk = typeof onAsk === 'function' && !disabled
      const send = value => {
        const question = String(value == null ? text : value).trim()
        if (!question || !canAsk) return
        setText('')
        onAsk(question, view)
      }
      return h('div', { className: 'gsp-aibar' },
        h('div', { className: 'gsp-aibar-top' },
          h('span', { className: 'gsp-aibar-badge' }, h(GspIcon, { name: 'sparkles', size: 14 }), fmt(t, 'aibar.title')),
          h('span', { className: 'gsp-aibar-ctx', title: parts.join(' · ') },
            branch ? h(GspIcon, { name: 'branch', size: 12 }) : null, parts.join(' · ') || '—')),
        h('div', { className: 'gsp-aibar-chips' }, chips.map(key => h('button', {
          key, type: 'button', className: 'gsp-ai-chip', disabled: !canAsk,
          onClick: () => send(fmt(t, key)),
        }, fmt(t, key)))),
        h('div', { className: 'gsp-aibar-input' },
          h('input', {
            className: 'gsp-input', value: text, disabled: !canAsk,
            placeholder: fmt(t, 'aibar.ph'),
            onChange: e => setText(e.target.value),
            onKeyDown: e => { if (e.key === 'Enter') { e.preventDefault(); send() } },
            'aria-label': fmt(t, 'aibar.title'),
          }),
          h('button', {
            type: 'button', className: 'gsp-btn gsp-small gsp-tone-ai',
            disabled: !canAsk || !text.trim(), onClick: () => send(),
          }, fmt(t, 'aibar.send'))))
    }

    /** 提议底部微调区：芯片给常用要求，输入框给自定义要求。 */
    function ProposalRefine({ t, gitMode, p, proposalType, chips, onRefine, onExplain }) {
      const [text, setText] = useState('')
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState('')
      useEffect(() => {
        if (!busy) return undefined
        const timer = setTimeout(() => {
          setBusy(false)
          setNote(fmt(t, 'aibar.timeout'))
        }, 90000)
        return () => clearTimeout(timer)
      }, [busy, p.id, t])
      const canRefine = typeof onRefine === 'function'
      const send = async (instruction) => {
        const value = String(instruction == null ? text : instruction).trim()
        if (!value || busy || !canRefine) return
        setBusy(true)
        setNote('')
        const out = await onRefine({
          proposalId: p.id,
          proposalType,
          originalSummary: p.summary || p.path || '',
          instruction: value,
        })
        if (out && out.ok) {
          setText('')
          setNote(fmt(t, 'proposal.refine.waiting'))
        } else {
          setBusy(false)
          setNote(fmt(t, 'aibar.failed'))
        }
      }
      return h('div', { className: 'gsp-refine' },
        h('div', { className: 'gsp-refine-row' }, (chips || []).map(chip => h('button', {
          key: chip.key, type: 'button', className: 'gsp-ai-chip',
          disabled: busy || (!chip.explain && !canRefine),
          onClick: () => (chip.explain ? (onExplain && onExplain(p)) : send(fmt(t, chip.key))),
        }, fmt(t, chip.key)))),
        h('div', { className: 'gsp-aibar-input' },
          h('input', {
            className: 'gsp-input', value: text, disabled: busy || !canRefine,
            placeholder: fmt(t, 'proposal.refine.ph'),
            onChange: e => setText(e.target.value),
            onKeyDown: e => { if (e.key === 'Enter') { e.preventDefault(); send() } },
            'aria-label': fmt(t, 'proposal.refine.ph'),
          }),
          h('button', {
            type: 'button', className: 'gsp-btn gsp-small gsp-tone-ai',
            disabled: busy || !canRefine || !text.trim(), onClick: () => send(),
          }, fmt(t, 'proposal.refine.send'))),
        busy
          ? h('div', { className: 'gsp-note' }, fmt(t, 'proposal.refine.waiting'))
          : note ? h('div', { className: 'gsp-note' }, note) : null)
    }

    Object.assign(DICTS.zh, {
      'hub.changed': '{n} 个文件有改动',
      'hub.changedItems': '{n} 项改动',
      'hub.clean': '工作区干净',
      'hub.latest': '最近存档',
      'hub.scope.staged': '仅保存 {n} 个文件的已暂存内容',
      'hub.scope.all': '保存全部 {n} 个改动文件',
      'hub.scope.items': '保存全部 {n} 项改动（含新目录中的文件）',
      'hub.quick': '快速存档',
      'hub.quick.git': '直接提交',
      'hub.custom': '写存档说明…',
      'hub.custom.git': '编辑提交说明…',
      'hub.suggest': '让 AI 为这 {n} 个文件分组',
      'hub.suggest.git': '让 AI 为 {n} 个文件建议提交分组',
      'hub.suggestItems': '让 AI 为这 {n} 项改动分组',
      'hub.suggestHint': '查看文件分组和说明，确认后再存档。',
      'hub.aiClean': '当前没有待存档的改动。',
      'hub.aiConflict': '解决文件冲突后即可使用智能存档。',
      'hub.aiConfirm': '先完成或取消当前操作。',
      'hub.review': '查看存档方案',
      'hub.review.git': '审阅提交分组',
      'hub.groups': 'AI 已整理出 {n} 组改动，等待你确认。',
      'hub.sending': '正在发送智能存档请求…',
      'hub.waiting': '等待 AI 给出存档方案…',
      'hub.delayed': 'AI 暂未返回方案',
      'hub.waitHint': '可以在当前对话查看进度，也可以手动存档。',
      'hub.failed': 'AI 智能存档请求未完成',
      'hub.offline': '当前会话无法使用 AI 智能存档，可手动存档。',
      'hub.retry': '重试智能存档',
      'hub.history': '查看存档历史',
      'hub.sync': '查看同步计划',
      'hub.ahead': '本地有 {n} 笔存档待推送。',
      'hub.nav': '仓库工具',
      'hub.nl': '用一句话操作 Git…',
    })
    Object.assign(DICTS.en, {
      'hub.changed': 'Changed files · {n}',
      'hub.changedItems': 'Changed entries · {n}',
      'hub.clean': 'Working tree is clean',
      'hub.latest': 'Latest save',
      'hub.scope.staged': 'Save staged changes only · files included: {n}',
      'hub.scope.all': 'Save all changes · files included: {n}',
      'hub.scope.items': 'Save all changes, including files in new directories',
      'hub.quick': 'Quick save',
      'hub.quick.git': 'Commit now',
      'hub.custom': 'Write a save message…',
      'hub.custom.git': 'Edit commit message…',
      'hub.suggest': 'Group changed files with AI ({n})',
      'hub.suggest.git': 'Suggest commit groups with AI ({n})',
      'hub.suggestItems': 'Group changes with AI ({n})',
      'hub.suggestHint': 'Review the file groups and messages before saving.',
      'hub.aiClean': 'There are no changes to save.',
      'hub.aiConflict': 'Resolve the file conflicts to use AI smart save.',
      'hub.aiConfirm': 'Finish or cancel the current action first.',
      'hub.review': 'Review save proposal',
      'hub.review.git': 'Review commit groups',
      'hub.groups': 'File groups ready for review: {n}.',
      'hub.sending': 'Requesting an AI save proposal…',
      'hub.waiting': 'Waiting for the AI proposal…',
      'hub.delayed': 'The AI proposal is taking longer',
      'hub.waitHint': 'Check this chat for progress or save manually.',
      'hub.failed': 'The AI smart save request did not finish',
      'hub.offline': 'AI smart save is unavailable in this chat. You can save manually.',
      'hub.retry': 'Retry smart save',
      'hub.history': 'View save history',
      'hub.sync': 'Review sync plan',
      'hub.ahead': 'Local saves to push: {n}.',
      'hub.nav': 'Repository tools',
      'hub.nl': 'Describe a Git action…',
    })

    // ── 阶段 1：安检 / 急救 / 打包 / 同步白话 / 代码考古 文案 ─────────────────
    Object.assign(DICTS.zh, {
      'safety.title': '存档前安检：{n} 个文件建议先看一眼',
      'safety.sub': '这些文件会写入存档，推送时也会上传。请核对后再决定。',
      'safety.tracked': '以下文件中有已跟踪或已暂存的内容，写入 .gitignore 无法排除。可先取消，调整暂存或分组后重试。',
      'safety.unavailable': '未能核对存档内容，已停止提交。请刷新后重试。',
      'safety.changed': '仓库、分支或待存内容已变化。请核对新范围后重新确认。',
      'safety.proposalChanged': '仓库或待存内容已变化，请让 AI 重新生成方案。',
      'safety.committed': 'Git 已创建提交，但未能确认暂存区同步完成。请核对分支、提交和暂存区，切勿直接重试。',
      'safety.groupScope': '每组提交所列文件的工作区版本，包括这些文件中尚未暂存的改动。',
      'safety.tutor': '优先提交暂存内容。暂存区为空时，用 git add -A 纳入全部改动。',
      'safety.ignored': '已更新 .gitignore，尚未提交。请核对新范围后再次存档。',
      'safety.secret': '疑似密钥 / 隐私文件',
      'safety.large': '超过 10 MB 的大文件',
      'safety.junk': '构建垃圾 / 系统文件',
      'safety.size': '{n} MB',
      'safety.ignore': '自动忽略并重新检查',
      'safety.ignore.git': '写入 .gitignore 并重新检查',
      'safety.force': '仍要一起存（强制继续）',
      'safety.force.git': '确认包含这些文件并提交',
      'safety.cancel': '先不存了',
      'safety.ignoring': '正在写入忽略规则…',
      'safety.failed': '自动忽略没成功：{msg}',
      'home.rescue.detached.title': '你当前不在任何分支上',
      'home.rescue.detached.body': '此时存档可能找不到归属。先新建一条分支接住当前进度最稳妥。',
      'home.rescue.merging.title': '合并停在半路',
      'home.rescue.merging.body': '先解决冲突文件，再点继续；也可以带备份取消。',
      'home.rescue.rebasing.title': '变基停在半路',
      'home.rescue.rebasing.body': '先解决冲突文件，再点继续；也可以带备份取消。',
      'home.rescue.cherry.title': '拣选停在半路',
      'home.rescue.cherry.body': '先解决冲突文件，再点继续；也可以带备份取消。',
      'home.rescue.branch': '新建分支接管当前进度',
      'home.rescue.branch.git': 'git switch -c 新分支',
      'home.rescue.continue': '继续',
      'home.rescue.continue.git': '继续（--continue）',
      'home.rescue.abort': '带备份取消',
      'home.rescue.abort.git': '恢复点后 --abort',
      'home.rescue.diagnose': '发给 AI 诊断',
      'home.files.ready': '已勾选 {n} 个文件用于批量操作。要只存这些文件，请先仅暂存它们。',
      'home.files.ready.git': '勾选 {n} 个文件用于批量操作。提交范围由暂存区决定，暂存区为空时提交全部改动。',
      'home.files.stashRest': '把未勾选的收进草稿箱',
      'home.files.stashRest.git': '收起未勾选文件到 stash',
      'home.files.stashMessage': '收进草稿箱（未勾选的文件）',
      'home.files.stashEmpty': '没有可收起的未勾选改动。',
      'home.files.stashChanged': '文件列表或勾选项已变化，请刷新后重试。',
      'sync.plain.clean': '云端和本地一样新，没有要下载或上传的存档。',
      'sync.plain.behind': '云端有 {b} 个新存档待下载。',
      'sync.plain.ahead': '本地有 {a} 个新存档待上传。',
      'sync.plain.both': '云端有 {b} 个新存档待下载，本地有 {a} 个新存档待上传。',
      'sync.noUpstream': '这个分支还没和云端绑定，第一次上传会把它发布成云端的新分支。',
      'sync.firstPublish': '首次发布此分支到云端',
      'sync.firstPublish.git': 'git push -u origin {branch}',
      'graph.mode.message': '搜说明',
      'graph.mode.code': '搜代码',
      'graph.mode.message.git': '--grep',
      'graph.mode.code.git': '-S',
      'graph.searchCodePh': '输入代码关键词，检索改过它的存档…',
      'graph.searchRun': '检索',
      'graph.searching': '检索中…',
      'graph.codeHits': '找到 {n} 个改过这段代码的存档',
      'graph.codeEmpty': '没有存档改过这段代码',
      'graph.codeErr': '代码检索失败：{msg}',
    })
    Object.assign(DICTS.en, {
      'safety.title': 'Pre-save check: {n} file(s) worth a look',
      'safety.sub': 'These files will be saved and uploaded if you push. Check them before continuing.',
      'safety.tracked': 'Some files are already tracked or staged. Adding them to .gitignore cannot exclude them. Cancel to adjust staging or groups.',
      'safety.unavailable': 'Could not verify the files to save. Save stopped. Refresh and try again.',
      'safety.changed': 'The repository, branch or files have changed. Review the current scope and confirm again.',
      'safety.proposalChanged': 'The repository or files have changed. Ask AI for a new proposal.',
      'safety.committed': 'Git created a commit. Index synchronization is unconfirmed. Check the branch, commit and index before trying again.',
      'safety.groupScope': 'Each group saves the working copies of its files, including unstaged edits.',
      'safety.tutor': 'Commit staged changes first. If nothing is staged, git add -A includes all changes.',
      'safety.ignored': 'Updated .gitignore. Nothing committed yet. Check the new scope before saving again.',
      'safety.secret': 'Possible secret or private file',
      'safety.large': 'Large file over 10 MB',
      'safety.junk': 'Build or system junk',
      'safety.size': '{n} MB',
      'safety.ignore': 'Ignore and check again',
      'safety.ignore.git': 'Write .gitignore and check again',
      'safety.force': 'Save them anyway',
      'safety.force.git': 'Include these files and commit',
      'safety.cancel': 'Not now',
      'safety.ignoring': 'Writing ignore rules…',
      'safety.failed': 'Auto-ignore failed: {msg}',
      'home.rescue.detached.title': 'You are not on a branch',
      'home.rescue.detached.body': 'New saves could lose their home. Create a branch to keep this progress.',
      'home.rescue.merging.title': 'Merge paused midway',
      'home.rescue.merging.body': 'Resolve the conflicted files, then continue. You can also cancel with a backup.',
      'home.rescue.rebasing.title': 'Rebase paused midway',
      'home.rescue.rebasing.body': 'Resolve the conflicted files, then continue. You can also cancel with a backup.',
      'home.rescue.cherry.title': 'Cherry-pick paused midway',
      'home.rescue.cherry.body': 'Resolve the conflicted files, then continue. You can also cancel with a backup.',
      'home.rescue.branch': 'Create a branch for this work',
      'home.rescue.branch.git': 'git switch -c <new-branch>',
      'home.rescue.continue': 'Continue',
      'home.rescue.continue.git': 'Continue (--continue)',
      'home.rescue.abort': 'Cancel with backup',
      'home.rescue.abort.git': 'Snapshot then --abort',
      'home.rescue.diagnose': 'Ask AI to diagnose',
      'home.files.ready': '{n} selected for batch actions. To save just these files, stage only them first.',
      'home.files.ready.git': '{n} selected for batch actions. Commit includes staged changes, or all changes if none are staged.',
      'home.files.stashRest': 'Move the rest to drafts',
      'home.files.stashRest.git': 'git stash push -- unselected files',
      'home.files.stashMessage': 'Stash unselected files',
      'home.files.stashEmpty': 'No unselected changes to stash.',
      'home.files.stashChanged': 'The file list or selection changed. Refresh and try again.',
      'sync.plain.clean': 'Cloud and local are in sync.',
      'sync.plain.behind': '{b} new save(s) to download from the cloud.',
      'sync.plain.ahead': '{a} new save(s) to upload.',
      'sync.plain.both': '{b} to download, {a} to upload.',
      'sync.noUpstream': 'This branch is not linked to the cloud yet. The first upload publishes it as a new cloud branch.',
      'sync.firstPublish': 'Publish this branch to the cloud',
      'sync.firstPublish.git': 'git push -u origin {branch}',
      'graph.mode.message': 'Messages',
      'graph.mode.code': 'Code',
      'graph.mode.message.git': '--grep',
      'graph.mode.code.git': '-S',
      'graph.searchCodePh': 'Search code changes by keyword…',
      'graph.searchRun': 'Search',
      'graph.searching': 'Searching…',
      'graph.codeHits': '{n} save(s) changed this code',
      'graph.codeEmpty': 'No save changed this code',
      'graph.codeErr': 'Code search failed: {msg}',
    })

    // ── 首次远程同步引导：上游关联 / 远程地址小白教程 / AI 教学 ───────────────
    Object.assign(DICTS.zh, {
      'error.upstreamTitle': '当前分支还没有和云端分支建立关联',
      'error.upstreamBody': '第一次同步需要先把本地分支和云端连起来。点下面的按钮会自动建立关联并上传，不用记命令。',
      'error.upstreamNeedRemote': '还没配置远程仓库，请先填写远程地址（下方有获取方法）。',
      'config.upstreamApply': '一键建立关联并首次推送（git push -u origin <分支>）',
      'config.upstreamBusy': '正在建立关联…',
      'remote.guideToggle': '不知道远程地址怎么获取？',
      'remote.guideHide': '收起获取方法',
      'remote.guideStep1': '① 打开 GitHub / Gitee / GitLab，点右上角「新建仓库（New repository）」。',
      'remote.guideStep2': '② 仓库名随便填，选择「空仓库」——不要勾选自动创建 README / .gitignore。',
      'remote.guideStep3': '③ 创建后复制页面上的 HTTPS 地址，粘贴到上面的输入框，保存即可。',
      'remote.guideFormat': '格式示例：https://github.com/用户名/仓库名.git',
      'remote.tutor': '让 AI 教我获取并绑定',
      'remote.tutorBusy': '正在准备教程…',
      'remote.tutorPrompt': '我想把这个仓库发布到云端，但我是 Git 新手。当前仓库路径：{cwd}；当前分支：{branch}。请用最简单的小白语言分步骤教我：1) 如何在 GitHub/Gitee 新建一个空仓库并复制 HTTPS 地址；2) 如何在 Git Save Point 里填写并绑定远程；3) 首次推送时如果要求输入账号、密码或 Token，应该怎么处理。每一步都给出具体点击位置和命令。',
      'remote.tutorSent': '已把教程请求发给当前 AI 会话，请稍候查看回复。',
      'remote.tutorCopied': '教程请求已复制到剪贴板，粘贴给 AI 即可。',
      'remote.tutorSelect': '请手动全选下面的教程请求，复制后发给 AI。',
      'diagnose.queued': '已投递到当前 AI 会话，请稍候查看回复。',
      'sync.firstPublishNote': '首次发布：「{branch}」会作为新分支上传到云端。',
      'remote.bindAndSync': '绑定仓库并同步当前分支',
      'remote.bindAndPush': '绑定仓库并推送当前分支',
    })
    Object.assign(DICTS.en, {
      'error.upstreamTitle': 'This branch is not linked to a cloud branch yet',
      'error.upstreamBody': 'The first sync needs to link this branch to the cloud. The button below links it and uploads automatically — no commands to remember.',
      'error.upstreamNeedRemote': 'No remote repository is configured yet. Please fill in the remote URL first (see the guide below).',
      'config.upstreamApply': 'Link and push for the first time (git push -u origin <branch>)',
      'config.upstreamBusy': 'Linking…',
      'remote.guideToggle': 'Not sure how to get the remote URL?',
      'remote.guideHide': 'Hide the guide',
      'remote.guideStep1': '1. Open GitHub / Gitee / GitLab and click “New repository”.',
      'remote.guideStep2': '2. Name it anything and choose an empty repository — do not add a README or .gitignore.',
      'remote.guideStep3': '3. Copy the HTTPS URL shown on that page, paste it above and save.',
      'remote.guideFormat': 'Example: https://github.com/username/repo.git',
      'remote.tutor': 'Let AI teach me',
      'remote.tutorBusy': 'Preparing the tutorial…',
      'remote.tutorPrompt': 'I want to publish this repository to the cloud, but I am new to Git. Repository path: {cwd}; current branch: {branch}. Please teach me step by step in the simplest beginner language: 1) how to create an empty repository on GitHub/Gitee and copy its HTTPS URL; 2) how to fill it in and link the remote in Git Save Point; 3) what to do when the first push asks for a username, password or token. Give exact clicks and commands for every step.',
      'remote.tutorSent': 'The tutorial request was sent to the current AI session. Check the reply shortly.',
      'remote.tutorCopied': 'The tutorial request was copied to your clipboard — paste it to the AI.',
      'remote.tutorSelect': 'Select and copy the tutorial request below, then send it to the AI.',
      'diagnose.queued': 'Delivered to the current AI session. Check the reply shortly.',
      'sync.firstPublishNote': 'First publish: “{branch}” will be uploaded as a new cloud branch.',
      'remote.bindAndSync': 'Link repository and sync current branch',
      'remote.bindAndPush': 'Link repository and push current branch',
    })

    // ── 阶段 2：随手问 AI / 提议微调 / AI 编排文案 ────────────────────────────
    Object.assign(DICTS.zh, {
      'aibar.title': '随手问 AI',
      'aibar.ph': '说说你想确认的改动…',
      'aibar.send': '问 AI',
      'aibar.ctx.files': '问 AI 时附带 {n} 个选中文件',
      'aibar.ctx.diff': '已附带当前 diff',
      'aibar.ctx.branches': '当前分支',
      'aibar.ctx.commits': '当前存档图',
      'aibar.ctx.proposal': '已附带 {n} 条提议',
      'aibar.waiting': '已发给 AI，等它推回更新方案…',
      'aibar.timeout': 'AI 还没有推回更新，可以先取消或重试。',
      'aibar.failed': 'AI 请求没发出去，请检查会话。',
      'aibar.chip.home.scope': '这轮改动会影响哪些功能？',
      'aibar.chip.home.risk': '有没有明显风险或漏改？',
      'aibar.chip.home.commit': '这些改动该怎么拆成存档？',
      'aibar.chip.files.missed': '检查漏改的关联文件',
      'aibar.chip.files.risk': '解释这些文件改动的风险',
      'aibar.chip.files.save': '这些文件该怎么打包存档？',
      'aibar.chip.diff.why': '这段改动为什么这样写？',
      'aibar.chip.diff.risk': '这个 diff 有什么边界风险？',
      'aibar.chip.diff.test': '需要补哪些测试？',
      'aibar.chip.branches.compare': '对比当前分支和主干差异',
      'aibar.chip.branches.switchRisk': '切分支前要注意什么？',
      'aibar.chip.branches.merge': '合并会带来哪些冲突？',
      'aibar.chip.history.explain': '解释这条存档做了什么',
      'aibar.chip.history.regression': '这次改动可能引入回归吗？',
      'aibar.chip.history.restore': '恢复这个文件要注意什么？',
      'proposal.refine.merge': '合并成一笔',
      'proposal.refine.split': '再拆细一点',
      'proposal.refine.tests': '排除测试/文档',
      'proposal.refine.explain': '解释原因',
      'proposal.refine.conservative': '换保守方案',
      'proposal.refine.ph': '补充你的微调要求…',
      'proposal.refine.send': '发给 AI 微调',
      'proposal.refine.waiting': '已发给 AI，等待更新方案…',
      'proposal.refine.explainQ': '请解释这个冲突的原因，并给出保守的处理建议：{path}',
      'nl.orchestrate': '交给 AI 拆解并生成确认卡',
      'home.guard.summarize': '总结刚才改了啥',
      'agent.previewReady': '当前没有可注入的 AI 会话，已生成可复制的 Prompt：',
      'agent.previewFailed': '生成 Prompt 失败：{reason}',
      'agent.copy': '复制 Prompt',
      'agent.previewCopied': '已复制 Prompt',
      'agent.copyFail': '复制失败，请手动选择文本。',
    })
    Object.assign(DICTS.en, {
      'aibar.title': 'Ask AI',
      'aibar.ph': 'Ask about the change you are looking at…',
      'aibar.send': 'Ask',
      'aibar.ctx.files': '{n} selected for AI questions',
      'aibar.ctx.diff': 'Current diff attached',
      'aibar.ctx.branches': 'Current branch',
      'aibar.ctx.commits': 'Current save graph',
      'aibar.ctx.proposal': '{n} proposal(s) attached',
      'aibar.waiting': 'Sent to the AI; waiting for an updated proposal…',
      'aibar.timeout': 'The AI has not pushed an update yet. You can cancel or retry.',
      'aibar.failed': 'The AI request did not go through. Check the chat session.',
      'aibar.chip.home.scope': 'Which features do these changes affect?',
      'aibar.chip.home.risk': 'Any obvious risks or missed files?',
      'aibar.chip.home.commit': 'How should these changes be split into saves?',
      'aibar.chip.files.missed': 'Check for related files I missed',
      'aibar.chip.files.risk': 'Explain the risk in these file changes',
      'aibar.chip.files.save': 'How should these files be packaged?',
      'aibar.chip.diff.why': 'Why was this change written this way?',
      'aibar.chip.diff.risk': 'What edge risks does this diff have?',
      'aibar.chip.diff.test': 'Which tests are needed?',
      'aibar.chip.branches.compare': 'Compare this branch with the mainline',
      'aibar.chip.branches.switchRisk': 'What to check before switching branches?',
      'aibar.chip.branches.merge': 'What conflicts could a merge bring?',
      'aibar.chip.history.explain': 'Explain what this save did',
      'aibar.chip.history.regression': 'Could this change cause a regression?',
      'aibar.chip.history.restore': 'What to watch out for when restoring this file?',
      'proposal.refine.merge': 'Squash into one',
      'proposal.refine.split': 'Split finer',
      'proposal.refine.tests': 'Exclude tests/docs',
      'proposal.refine.explain': 'Explain why',
      'proposal.refine.conservative': 'More conservative',
      'proposal.refine.ph': 'Add your refinement request…',
      'proposal.refine.send': 'Refine with AI',
      'proposal.refine.waiting': 'Sent to the AI; waiting for an updated proposal…',
      'proposal.refine.explainQ': 'Explain why this conflict happened and suggest a conservative fix: {path}',
      'nl.orchestrate': 'Let AI split this into confirmation cards',
      'home.guard.summarize': 'Summarize this turn',
      'agent.previewReady': 'No injectable AI chat right now. Here is a copyable prompt:',
      'agent.previewFailed': 'Could not build the prompt: {reason}',
      'agent.copy': 'Copy prompt',
      'agent.previewCopied': 'Prompt copied',
      'agent.copyFail': 'Copy failed; select the text manually.',
    })

    Object.assign(DICTS.zh, {
      'bench.workspace': '工作区',
      'bench.history': '时光机',
      'bench.vault': '保险箱',
      'bench.stash': '草稿箱',
      'bench.recovery': '安全恢复点',
      'bench.tabs': '工作台视图',
      'bench.back': '返回{name}',
      'bench.branches': '分支快切',
      'bench.detached': '游离 HEAD',
      'bench.plain': '自然',
      'bench.dock': '智能存档面板',
      'bench.input': '写存档说明、输入指令或问 AI…',
      'bench.route': '输入用途',
      'bench.auto': '自动识别',
      'bench.message': '存档说明',
      'bench.command': '操作指令',
      'bench.ask': '问 AI',
      'bench.save': '按说明存档',
      'bench.save.git': '提交说明',
      'bench.run': '执行指令',
      'bench.split': DICTS.zh['home.save.ai'],
      'bench.options': '存档选项',
      'bench.review': '审阅 AI 方案 ({n})',
      'bench.explain': '解释这轮改了啥',
      'bench.guard': 'AI 改码后 · {n} 个文件有改动',
      'bench.guardItems': 'AI 改码后 · {n} 项改动',
      'bench.summarize': '总结改动',
      'bench.undo': '退回改码前',
      'bench.style': '提交风格',
      'bench.sync': '云端同步',
      'bench.files': '文件',
      'bench.oneConflict': '处理第一个冲突',
      'bench.proposals': 'AI 方案审阅',
    })
    Object.assign(DICTS.en, {
      'bench.workspace': 'Workspace',
      'bench.history': 'Time machine',
      'bench.vault': 'Vault',
      'bench.stash': 'Drafts',
      'bench.recovery': 'Recovery points',
      'bench.tabs': 'Workbench views',
      'bench.back': 'Back to {name}',
      'bench.branches': 'Switch branches',
      'bench.detached': 'Detached HEAD',
      'bench.plain': 'Plain',
      'bench.dock': 'Smart save panel',
      'bench.input': 'Write a save message, enter a command, or ask AI…',
      'bench.route': 'Use this input as',
      'bench.auto': 'Auto',
      'bench.message': 'Save message',
      'bench.command': 'Command',
      'bench.ask': 'Ask AI',
      'bench.save': 'Save with message',
      'bench.save.git': 'Commit with message',
      'bench.run': 'Run command',
      'bench.split': DICTS.en['home.save.ai'],
      'bench.options': 'Save options',
      'bench.review': 'Review AI proposals ({n})',
      'bench.explain': 'Explain these changes',
      'bench.guard': 'After AI edits · {n} changed files',
      'bench.guardItems': 'After AI edits · {n} changed items',
      'bench.summarize': 'Summarize changes',
      'bench.undo': 'Undo AI edits',
      'bench.style': 'Commit style',
      'bench.sync': 'Cloud sync',
      'bench.files': 'Files',
      'bench.oneConflict': 'Resolve first conflict',
      'bench.proposals': 'AI proposal review',
    })

    function saveScope(t, summary) {
      if (summary.saveError) return fmt(t, 'safety.unavailable')
      const n = summary.saveCount ?? summary.paths?.length
      return summary.scope === 'staged' || summary.staged > 0
        ? fmt(t, 'hub.scope.staged', { n: n ?? summary.staged })
        : fmt(t, n == null && summary.untrackedDirs ? 'hub.scope.items' : 'hub.scope.all', { n: n ?? summary.changed ?? 0 })
    }

    const PRIMARY_VIEWS = ['workspace', 'history', 'vault']
    const VAULT_VIEWS = ['stash', 'recovery']

    function dockRoute(text) {
      const value = text.trim().replace(/^(?:请(?:帮我)?|帮我|please\s+|help me\s+)\s*/i, '')
      if (!value) return 'quick'
      if (/^(?:[^\s:(]+(?:\([^)]*\))?!?:\s|[✨🐛🧪🧹])/u.test(value)) return 'message'
      if (/[?？]$/.test(value) || /^(?:what|why|how|which|can|could|would|is|are|should|explain|summari[sz]e|review|show me|tell me)\b/i.test(value) ||
          /^(?:解释|分析|总结|为什么|怎么|如何|哪些|是否|能否|看看|审查|告诉我)|(?:改了啥|有哪些风险|该怎么做)$/.test(value)) return 'ask'
      if (/^(?:先)?(?:存[个一下档]|保存|提交|暂存|收进|搁置|取回|找回|撤销|回退|回档|恢复|还原|切到|切换|换分支|合并|合入|同步|上传|推送|拉取|(?:开|建|创|新建|另建|删).{0,24}(?:分支|副本|新档)|把.{1,24}(?:存档|提交|推送|切到|合并|收起))/.test(value) ||
          /^(?:git|save|commit|stash|sync|push|pull|switch|checkout|merge|revert|undo|restore|branch|(?:new|create|open|delete)\s+(?:[\w-]+\s+){0,4}branch)\b/i.test(value)) return 'command'
      return 'message'
    }

    // The host recognizes one intent at a time. Keep compound requests intact for AI.
    function dockCommand(text, result) {
      if (!result?.ok) return { issue: 'nl.failed' }
      if (result.complex || /&&|\|\||[;\n]|然后|接着|再(?:推送|切换|提交|合并|同步|存档)|\bthen\b/i.test(text)) return { issue: 'nl.complex' }
      if (!result.classified || !result.plan) return { issue: 'nl.unknown' }
      const input = { ...result.classified.params, ...result.plan.input }
      if (/^(?:(?:请(?:帮我)?|帮我)?删(?:除|掉)?(?:本地)?分支|(?:please\s+)?(?:delete|remove)\s+(?:(?:the|local)\s+)*branch\b)/i.test(text)) {
        return { action: 'branchDelete', input: { branchName: input.branchName || '' } }
      }
      if (/^git\s/.test(text)) {
        const branch = /^git (switch -c|checkout -b|branch -d|switch|checkout) ((?!-)\S+)$/.exec(text)
        if (branch) {
          const actions = { 'switch -c': 'branch', 'checkout -b': 'branch', 'branch -d': 'branchDelete', switch: 'switchBranch', checkout: 'switchBranch' }
          return { action: actions[branch[1]], input: { branchName: branch[2] } }
        }
        // Do not turn an unrecognized Git flag or a chain into a different Git action.
        const scripts = result.plan.scripts || []
        if (scripts.length !== 1 || scripts[0] !== text) return { issue: 'nl.unknown' }
      }
      return { action: result.classified.action, input }
    }

    function SegmentedTabs({ items, active, onChange, t, label, id }) {
      const selectKey = (event, index) => {
        const delta = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : delta ? (index + delta + items.length) % items.length : -1
        if (next < 0) return
        event.preventDefault()
        event.currentTarget.parentElement.children[next].focus()
        onChange(items[next])
      }
      return h('div', { className: 'gsp-tabs' + (items === VAULT_VIEWS ? ' gsp-tabs-inner' : ''), role: 'tablist', 'aria-label': label },
        items.map((item, i) => h('button', { type: 'button', role: 'tab', key: item, id: id + '-' + item,
          'aria-selected': item === active, 'aria-controls': id + '-panel', tabIndex: item === active ? 0 : -1,
          onKeyDown: e => selectKey(e, i), onClick: () => onChange(item),
        }, fmt(t, 'bench.' + item))))
    }

    function BranchPopover({ t, gitMode, snap, onStart, onAskContext }) {
      const current = snap.branch
      const others = (snap.branches || []).filter(b => !b.current && b.name !== current)
      const actionLabel = (key, name) => tl(t, gitMode, 'home.branch.' + key) + ' · ' + name
      return h('div', { className: 'gsp-popover', role: 'dialog', tabIndex: -1, 'aria-label': fmt(t, 'bench.branches') },
        h('div', { className: 'gsp-branch-heading' },
          h('span', { className: 'gsp-branch-caption' }, fmt(t, 'home.branch.current'), ' · ', current || fmt(t, 'bench.detached')),
          h('button', { type: 'button', className: 'gsp-text-btn', onClick: () => onStart('branch', {}) },
            h(GspIcon, { name: 'plus', size: 12 }), tl(t, gitMode, 'home.branch.new'))),
        h('div', { className: 'gsp-branch-list' }, others.length ? others.map(b => h('div', { key: b.name, className: 'gsp-branch-choice' },
          h('button', { type: 'button', className: 'gsp-branch-row', 'aria-label': actionLabel('switch', b.name),
            onClick: () => onStart('switchBranch', { branchName: b.name }) },
            h(GspIcon, { name: 'branch', size: 14 }), h('span', { className: 'gsp-branch-name' }, b.name)),
          ['merge', 'delete'].map(key => h('button', { key, type: 'button', className: 'gsp-text-btn', 'aria-label': actionLabel(key, b.name),
            onClick: () => onStart(key === 'merge' ? 'merge' : 'branchDelete', { branchName: b.name }) }, tl(t, gitMode, 'home.branch.' + key)))))
          : h('div', { className: 'gsp-note' }, fmt(t, 'home.branch.none'))),
        h('details', null, h('summary', { className: 'gsp-branch-caption' }, fmt(t, 'bench.ask')),
          h(ContextualAiBar, { t, gitMode, view: 'branches', branch: current, onAsk: onAskContext })))
    }

    function CompactHeader({ t, gitMode, snap, menu, onMenu, onSettings, onStart, onMode, globalMode, preparing, repoPicker, onAskContext }) {
      const bar = useRef(null)
      useEffect(() => {
        if (!menu || !bar.current) return
        const el = bar.current
        const popup = el.querySelector('[role="dialog"]')
        const first = popup?.querySelector('button:not(:disabled)') || popup
        first?.focus()
        const outside = e => { if (!el.contains(e.target)) onMenu(null) }
        const escape = e => {
          if (e.key !== 'Escape' || e.defaultPrevented) return
          onMenu(null)
          el.querySelector('[data-menu="' + menu + '"]')?.focus()
        }
        document.addEventListener('pointerdown', outside)
        document.addEventListener('keydown', escape)
        return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
      }, [menu, onMenu])
      const toggle = key => onMenu(menu === key ? null : key)
      const start = (action, input) => { onMenu(null); return onStart(action, input) }
      const repo = snap?.repo
      const branch = snap?.branch || fmt(t, 'bench.detached')
      const { ahead = 0, behind = 0 } = snap?.aheadBehind || {}
      const counts = fmt(t, 'home.sync.badge', { a: ahead, b: behind })
      const sync = preparing === 'sync' ? fmt(t, 'busy.plan') : tl(t, gitMode, 'home.sync')
      return h('header', { className: 'gsp-head', ref: bar,
        onBlur: e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) onMenu(null) },
      }, h(Shield, { snap, t }),
      repo ? h('div', { className: 'gsp-repo-branch' },
        h('button', { type: 'button', className: 'gsp-cwd', 'data-menu': 'repo', title: fmt(t, 'dir.changeRepo') + ' · ' + snap.root,
          'aria-haspopup': 'dialog', 'aria-expanded': menu === 'repo', onClick: () => toggle('repo'),
        }, h('span', { className: 'gsp-cwd-name' }, repoShortPath(snap.root).split('/').pop() || fmt(t, 'dir.changeRepo')),
        h(GspIcon, { name: 'chevron', direction: 'down', size: 10 })),
        h('button', { type: 'button', className: 'gsp-branch-pill', 'data-menu': 'branches', title: fmt(t, 'bench.branches') + ' · ' + branch,
          'aria-haspopup': 'dialog', 'aria-expanded': menu === 'branches', onClick: () => toggle('branches'),
        }, h(GspIcon, { name: 'branch', size: 12 }), h('span', { className: 'gsp-cwd-name' }, branch)))
        : h('span', { className: 'gsp-head-sub' }, fmt(t, 'tab.title')),
      repo ? h('button', { type: 'button', className: 'gsp-head-sync', disabled: preparing === 'sync',
        title: sync + ' · ' + (snap.aheadBehind ? counts : fmt(t, 'sync.noUpstream')), 'aria-label': sync + (snap.aheadBehind ? ' · ' + counts : ''),
        onClick: () => start('sync', {}),
      }, h(GspIcon, { name: 'cloud' }), snap.aheadBehind ? h('span', { className: 'gsp-sync-counts', 'aria-hidden': true },
        h(GspIcon, { name: 'arrow', direction: 'up', size: 9 }), ahead, h(GspIcon, { name: 'arrow', direction: 'down', size: 9 }), behind) : null) : null,
      h(ModeSwitch, { t, mode: gitMode ? 'git' : 'plain', onMode, hint: fmt(t, globalMode ? 'mode.globalHint' : 'mode.pageHint') }),
      repo ? h('button', { className: 'gsp-head-tool', type: 'button', title: fmt(t, 'home.settings'), 'aria-label': fmt(t, 'home.settings'),
        onClick: onSettings }, h(GspIcon, { name: 'settings' })) : null,
      repo && menu === 'repo' ? h('div', { className: 'gsp-popover', role: 'dialog', tabIndex: -1, 'aria-label': fmt(t, 'dir.changeRepo') }, repoPicker) : null,
      repo && menu === 'branches' ? h(BranchPopover, { t, gitMode, snap, onStart: start,
        onAskContext: (q, where) => { onMenu(null); return onAskContext(q, where) } }) : null)
    }

    function CommandDock({ id, t, gitMode, snap, api2, draft, onDraft, saving, preparing, confirming,
      aiAvailable, aiUnavailableReason, task, proposal, proposals, onReview, onQuickSave, onSaveMessage, onStart,
      onAgentTask, onAskContext, onAiTask, onConflict, selectedCount, commitStyle, commitStyleCustom, onSaveStyle, guard }) {
      const [busy, setBusy] = useState(false)
      const [fallback, setFallback] = useState(null)
      const revision = useRef(0)
      useEffect(() => () => { revision.current++ }, [])
      const { text, mode } = draft
      const value = text.trim()
      const questions = [...AIBAR_CHIPS.home, ...AIBAR_CHIPS.files].map(key => fmt(t, key))
      const phrases = ['save', 'branch', 'sync', 'stash'].map(key => fmt(t, 'home.nl.quick.' + key))
      const autoRoute = questions.includes(value) ? 'ask' : phrases.includes(value) ? 'command' : dockRoute(value)
      const route = value && mode !== 'auto' ? mode : autoRoute
      const change = (next, intent = mode) => {
        revision.current++
        setBusy(false)
        setFallback(null)
        onDraft({ text: next, mode: intent })
      }
      const summary = snap.summary || {}
      const dirty = !!summary.changed
      const conflicts = !!summary.conflicts
      const phase = task?.phase
      const waiting = phase === 'waiting' || phase === 'sending'
      const blocked = !!(saving || preparing || confirming)
      const canSave = dirty && !conflicts && !blocked
      const canSmartSave = !blocked && !conflicts && (proposal || (dirty && aiAvailable && !waiting))
      let aiDetail = ''
      if (blocked) aiDetail = fmt(t, saving ? 'busy.save' : preparing ? 'busy.plan' : 'hub.aiConfirm')
      else if (conflicts) aiDetail = fmt(t, 'hub.aiConflict')
      else if (proposal) aiDetail = fmt(t, 'hub.groups', { n: (proposal.groups || []).length })
      else if (waiting || phase === 'delayed') aiDetail = fmt(t, 'hub.' + phase) + ' ' + fmt(t, 'hub.waitHint')
      else if (phase === 'failed') aiDetail = task.text || fmt(t, 'hub.failed')
      else if (!dirty) aiDetail = fmt(t, 'hub.aiClean')
      else if (!aiAvailable) aiDetail = aiUnavailableReason || fmt(t, 'hub.offline')
      const smartSaveName = fmt(t, 'bench.split')
      const smartSaveLabel = proposal ? tl(t, gitMode, 'hub.review') : phase === 'delayed' || phase === 'failed'
        ? fmt(t, 'hub.retry') : smartSaveName
      const ask = question => onAskContext(question, selectedCount || AIBAR_CHIPS.files.some(key => fmt(t, key) === question) ? 'files' : 'home')
      const preview = async () => {
        const id = ++revision.current
        setBusy(true)
        setFallback(null)
        try {
          const out = await api2('nlIntent', { text: value })
          if (revision.current !== id) return
          const command = dockCommand(value, out)
          if (command.issue) {
            setFallback({ text: value, key: command.issue })
            return
          }
          // A recognized intent goes straight to the normal editable confirmation.
          await onStart(command.action, command.input, value)
        } finally { if (revision.current === id) setBusy(false) }
      }
      const run = () => {
        if (busy || blocked) return
        if (route === 'ask') return ask(value)
        if (route === 'command') return preview()
        if (!canSave) return
        return route === 'quick' ? onQuickSave() : onSaveMessage(value)
      }
      const savingFiles = route === 'quick' || route === 'message'
      const runLabel = saving ? fmt(t, 'busy.save') : busy ? fmt(t, 'nl.preview') : tl(t, gitMode,
        { quick: 'hub.quick', message: 'bench.save', command: 'bench.run', ask: 'bench.ask' }[route])
      const chip = (label, action, icon) => h('button', { type: 'button', className: 'gsp-ai-chip', onClick: action },
        h(GspIcon, { name: icon, size: 12 }), label)
      const freeAsk = () => ask(fmt(t, 'bench.explain'))
      return h('section', { className: 'gsp-command-dock', 'aria-label': fmt(t, 'bench.dock') },
        h('div', { className: 'gsp-dock-heading' },
          h('strong', null, fmt(t, 'bench.dock')),
          selectedCount ? h('span', { className: 'gsp-dock-scope' }, fmt(t, 'aibar.ctx.files', { n: selectedCount })) : null,
          h('button', { type: 'button', className: 'gsp-text-btn', disabled: !canSave,
            onClick: () => onStart('save', route === 'message' ? { message: value } : {}) }, fmt(t, 'bench.options'))),
        h('div', { className: 'gsp-dock-input' },
          h('input', { className: 'gsp-input', value: text, list: id, placeholder: fmt(t, 'bench.input'), 'aria-label': fmt(t, 'bench.input'),
            onChange: e => change(e.target.value), onKeyDown: e => {
              if (e.key === 'Enter' && !e.nativeEvent?.isComposing && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); run() }
            } }),
          h('datalist', { id }, [...phrases, ...questions].map(phrase => h('option', { key: phrase, value: phrase }))),
          value ? h('select', { value: mode, 'aria-label': fmt(t, 'bench.route'), title: fmt(t, 'bench.route'),
            onChange: e => change(text, e.target.value) }, ['auto', 'message', 'command', 'ask'].map(key =>
            h('option', { key, value: key }, fmt(t, 'bench.' + key)))) : null),
        h('div', { className: 'gsp-dock-chips' },
          conflicts ? chip(fmt(t, 'bench.oneConflict'), onConflict, 'diff') : chip(fmt(t, 'bench.explain'), freeAsk, 'sparkles'),
          dirty && aiAvailable ? chip(tl(t, gitMode, 'home.ai.review'), () => onAgentTask('reviewChanges', {}), 'search')
            : chip(fmt(t, 'home.nl.quick.branch'), () => onStart('branch', {}), 'branch'),
          conflicts ? chip(fmt(t, 'aibar.chip.files.risk'), () => ask(fmt(t, 'aibar.chip.files.risk')), 'sparkles') : null),
        h('div', { className: 'gsp-dock-actions' },
          h('button', { type: 'button', className: 'gsp-hub-primary gsp-tone-primary', disabled: !canSmartSave,
            'aria-busy': !proposal && waiting, 'aria-label': smartSaveLabel === smartSaveName ? smartSaveLabel : smartSaveName + ' · ' + smartSaveLabel,
            title: smartSaveLabel + ' · ' + (aiDetail || fmt(t, 'hub.suggestHint')),
            onClick: proposal ? () => onReview(proposal) : () => onAgentTask('smartSave', {}) },
          h(GspIcon, { name: 'sparkles', size: 16 }), h('span', { className: 'gsp-dock-label' }, smartSaveLabel)),
          h('button', { type: 'button', className: 'gsp-dock-run', onClick: run,
            disabled: blocked || busy || (savingFiles && !canSave), 'aria-label': runLabel,
            'aria-busy': !!saving || busy, title: savingFiles ? saveScope(t, summary) : runLabel },
          h(GspIcon, { name: route === 'ask' ? 'sparkles' : route === 'command' ? 'terminal' : 'save', size: 14 }),
          h('span', { className: 'gsp-dock-label' }, runLabel),
          savingFiles && !saving && summary.saveCount > 0 ? h('span', { style: { whiteSpace: 'nowrap', flex: 'none' } }, '· ' + summary.saveCount) : null),
          h(CommitStyleQuickBar, { t, style: commitStyle, custom: commitStyleCustom, onSaveStyle, compact: true })),
        dirty ? h('div', { className: 'gsp-dock-scope' }, saveScope(t, summary)) : null,
        aiDetail ? h('div', { className: 'gsp-dock-status', role: 'status' }, aiDetail) : null,
        proposals.length && (proposals.length > 1 || !proposal || !canSmartSave) ? h('button', {
          type: 'button', className: 'gsp-text-btn', onClick: () => onReview(),
        }, fmt(t, 'bench.review', { n: proposals.length })) : null,
        fallback ? h('div', { className: 'gsp-nl-prev', role: 'status' },
          h('div', null, fmt(t, fallback.key)),
          h('div', { className: 'gsp-pop-actions' },
            h(DiagnoseButton, { t, api2, label: fmt(t, 'nl.askAi'), payload: { kind: 'nl', text: fallback.text } }),
            h('button', { className: 'gsp-btn gsp-small', onClick: () => onAiTask('nlOrchestrate', { query: fallback.text }) }, fmt(t, 'nl.orchestrate')),
            h('button', { className: 'gsp-text-btn', onClick: () => setFallback(null) }, fmt(t, 'nl.cancel')))) : null,
        guard)
    }

    function CommitProposalCard({ p, t, gitMode, onApply, onDismiss, onAppendGitignore, onRefine, onExplain, commitStyle, commitStyleCustom, onSaveStyle }) {
      const groups = Array.isArray(p.groups) ? p.groups : []
      const [picked, setPicked] = useState(() => groups.map(() => true))
      const [msgs, setMsgs] = useState(() => groups.map(g => String(g.message || '')))
      const [expanded, setExpanded] = useState({})
      const [ignored, setIgnored] = useState({})
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState('')
      const groupSig = groups.map(g => String(g.id || '') + ':' + String(g.message || '') + ':' + (g.paths || []).join(',')).join('|')
      useEffect(() => {
        setPicked(groups.map(() => true))
        setMsgs(groups.map(g => String(g.message || '')))
        setExpanded({})
        setNote('')
      }, [p.id, groupSig])
      const count = groups.filter((g, i) => picked[i]).length
      const fileLabels = (group, showAll) => {
        const paths = group.paths || []
        const renames = new Map((group.renames || []).map(file => [file.path, pathLabel(file)]))
        return (showAll ? paths : paths.slice(0, 8)).map(path => {
          const label = renames.get(path) || path
          return h('span', { className: 'gsp-prop-file', key: path, title: label }, label)
        })
      }
      const build = indexes => indexes.map(i => ({
        ...(groups[i].id ? { id: groups[i].id } : {}),
        message: String(msgs[i] || groups[i].message || '').trim(),
        paths: groups[i].paths || [],
      }))
      const submit = async (indexes) => {
        if (busy || indexes.length === 0) { if (!indexes.length) setNote(fmt(t, 'proposal.commits.none')); return }
        setBusy(true)
        const out = await onApply({ id: p.id, groups: build(indexes) })
        setBusy(false)
        if (out?.remaining?.length) setNote(fmt(t, 'proposal.commits.partial', { n: out.remaining.length }))
        else if (out?.ok) setNote(fmt(t, 'proposal.commits.done', { n: out.completed?.length ?? indexes.length }))
        else setNote('')
        return out
      }
      const ignoreOne = async (path) => {
        if (!onAppendGitignore) return
        const out = await onAppendGitignore([path])
        if (out && out.ok !== false) setIgnored(v => ({ ...v, [path]: true }))
      }
      return h('div', { className: 'gsp-tray-card gsp-attn' },
        h('div', { className: 'gsp-prop-head' },
          h('div', { style: { minWidth: 0 } },
            h('div', { className: 'gsp-prop-title' }, h(GspIcon, { name: 'sparkles', size: 14 }), ' ', fmt(t, 'proposal.commits.title')),
            h('div', { className: 'gsp-prop-sub' }, groups.length > 1 ? fmt(t, 'proposal.commits.split', { n: groups.length }) : fmt(t, 'proposal.commits.single'))),
          h('span', { style: { flex: 1 } }),
          h('button', { className: 'gsp-btn gsp-ghost gsp-small', onClick: () => onDismiss(p.id), 'aria-label': fmt(t, 'proposal.close') }, h(GspIcon, { name: 'close', size: 14 }))),

        p.summary ? h('div', { className: 'gsp-prop-sub' }, p.summary) : null,
        h('div', { className: 'gsp-note' }, fmt(t, 'safety.groupScope')),
        onSaveStyle ? h(CommitStyleQuickBar, {
          t, style: commitStyle, custom: commitStyleCustom, onSaveStyle,
          extra: onRefine ? h('button', {
            type: 'button',
            className: 'gsp-style-pill gsp-tone-ai',
            disabled: busy,
            onClick: () => {
              setNote(fmt(t, 'style.reapplySent', { name: styleBadgeLabel(t, commitStyle, commitStyleCustom) }))
              onRefine({
                proposalId: p.id,
                proposalType: 'commits',
                originalSummary: p.summary || '',
                instruction: fmt(t, 'style.reapplyPrompt'),
              })
            },
          }, h(GspIcon, { name: 'sparkles', size: 14 }), fmt(t, 'style.reapply')) : null,
        }) : null,
        h('div', { className: 'gsp-prop-groups' }, groups.map((g, i) => h('div', { className: 'gsp-prop-group', key: g.id || i },
          h('label', { className: 'gsp-prop-check' },
            h('input', {
              type: 'checkbox', checked: !!picked[i],
              onChange: e => setPicked(v => v.map((x, j) => j === i ? !!e.target.checked : x)),
            }),
            h('span', { className: 'gsp-prop-title' }, fmt(t, 'proposal.commits.group', { n: i + 1 })),
            h('span', { className: 'gsp-prop-sub' }, fmt(t, 'proposal.commits.files', { n: (g.paths || []).length }))),
          h('div', { className: 'gsp-prop-body' },
            h('div', { className: 'gsp-prop-row' },
              h('input', {
                className: 'gsp-input gsp-prop-msg', value: msgs[i] || '',
                placeholder: fmt(t, 'proposal.commits.messagePh'),
                onChange: e => setMsgs(v => v.map((x, j) => j === i ? e.target.value : x)),
              }),
              h('button', {
                className: 'gsp-btn gsp-small gsp-tone-ai', disabled: busy,
                onClick: () => submit([i]),
              }, fmt(t, 'proposal.commits.one'))),
            g.reason ? h('div', { className: 'gsp-prop-reason' }, g.reason) : null,
            h('div', { className: 'gsp-prop-files' }, fileLabels(g, expanded[i])),
            (g.paths || []).length > 8
              ? h('button', { className: 'gsp-btn gsp-ghost gsp-small', onClick: () => setExpanded(v => ({ ...v, [i]: !v[i] })) },
                fmt(t, expanded[i] ? 'proposal.collapse' : 'proposal.expand', { n: (g.paths || []).length }))
              : null)))),

        (p.exclude || []).length > 0
          ? h('div', { className: 'gsp-prop-exclude' },
            h('div', { className: 'gsp-prop-title' }, fmt(t, 'proposal.commits.exclude')),
            h('div', { className: 'gsp-prop-reason' }, fmt(t, 'proposal.commits.excludeHint')),
            (p.exclude || []).map(x => h('div', { className: 'gsp-prop-exclude-row', key: x.path },
              h('span', { className: 'gsp-prop-file' }, x.path),
              x.reason ? h('span', { className: 'gsp-prop-reason' }, x.reason) : null,
              x.gitignore
                ? h('button', {
                  className: 'gsp-btn gsp-small gsp-tone-warn', disabled: !!ignored[x.path],
                  onClick: () => ignoreOne(x.path),
                }, ignored[x.path] ? fmt(t, 'proposal.commits.gitignoreDone') : fmt(t, 'proposal.commits.gitignore'))
                : null)))
          : null,

        h(ProposalRefine, {
          t, gitMode, p, proposalType: 'commits',
          chips: COMMIT_REFINE_CHIPS, onRefine, onExplain,
        }),

        note ? h('div', { className: 'gsp-note' }, note) : null,
        h('div', { className: 'gsp-prop-actions' },
          h('span', { style: { flex: 1 } }),
          h('button', {
            className: 'gsp-btn gsp-tone-save', disabled: busy || count === 0,
            onClick: () => submit(groups.map((g, i) => i).filter(i => picked[i])),
          }, h(GspIcon, { name: 'check', size: 14 }), busy ? fmt(t, 'busy.save') : fmt(t, 'proposal.commits.apply', { n: count }))))
    }

    function AgentProposalTray({
      t, gitMode, proposals, onDismiss, onApplyCommits, onApplyConflict,
      onApplyAction, onOpenAction, onOpenDiff, onAppendGitignore, onRefine, onExplainProposal,
      commitStyle, commitStyleCustom, onSaveStyle,
    }) {
      const list = Array.isArray(proposals) ? proposals : []
      if (list.length === 0) return null
      return h('div', { className: 'gsp-tray' },
        h('div', { className: 'gsp-tray-head' },
          h('span', { className: 'gsp-tray-title' }, h(GspIcon, { name: 'sparkles', size: 14 }), ' ', fmt(t, 'proposal.title')),
          h('span', { className: 'gsp-tray-count' }, fmt(t, 'proposal.count', { n: list.length })),
          h('span', { className: 'gsp-tray-sp' })),
        h('div', { className: 'gsp-tray-list' }, list.map(p => {
          if (p.kind === 'commits') {
            return h(CommitProposalCard, {
              key: p.id, p, t, gitMode,
              onApply: onApplyCommits, onDismiss: onDismiss, onAppendGitignore,
              onRefine, onExplain: onExplainProposal,
              commitStyle, commitStyleCustom, onSaveStyle,
            })
          }
          if (p.kind === 'conflict') {
            const decisions = Array.isArray(p.decisions) ? p.decisions : []
            return h('div', { className: 'gsp-tray-card gsp-attn', key: p.id },
              h('div', { className: 'gsp-prop-head' },
                h('div', { style: { minWidth: 0 } },
                  h('div', { className: 'gsp-prop-title' }, h(GspIcon, { name: 'sparkles', size: 14 }), ' ', fmt(t, 'proposal.conflict.title')),
                  h('div', { className: 'gsp-prop-sub' }, p.summary || fmt(t, 'proposal.conflict.count', { n: p.count || decisions.length }))),
                h('span', { style: { flex: 1 } }),
                h('button', { className: 'gsp-btn gsp-ghost gsp-small', onClick: () => onDismiss(p.id), 'aria-label': fmt(t, 'proposal.close') }, h(GspIcon, { name: 'close', size: 14 }))),
              h('div', { className: 'gsp-prop-reason' }, fmt(t, 'proposal.conflict.path', { path: p.path || '' })),
              h('div', { className: 'gsp-prop-files' }, decisions.map(d => h('span', { className: 'gsp-prop-file', key: String(d.blockId) },
                '#' + (Number(d.blockId) + 1) + ' ' + choiceLabel(t, gitMode, p.rebasing, d.choice)))),
              h(ProposalRefine, {
                t, gitMode, p, proposalType: 'conflict',
                chips: CONFLICT_REFINE_CHIPS, onRefine, onExplain: onExplainProposal,
              }),
              h('div', { className: 'gsp-prop-actions' },
                h('button', { className: 'gsp-btn gsp-small gsp-btn-view', onClick: () => onOpenDiff(p.path) }, h(GspIcon, { name: 'diff', size: 14 }), tl(t, gitMode, 'proposal.conflict.view')),
                h('button', {
                  className: 'gsp-btn gsp-small gsp-tone-save',
                  onClick: () => onApplyConflict(conflictPayload(p, p.path, decisions)),
                }, h(GspIcon, { name: 'check', size: 14 }), tl(t, gitMode, 'proposal.conflict.apply')),
                h('button', { className: 'gsp-btn gsp-small gsp-prop-ignore', onClick: () => onDismiss(p.id) }, fmt(t, 'proposal.ignore'))))
          }
          const scripts = (p.plan && p.plan.scripts) || []
          return h('div', { className: 'gsp-tray-card gsp-attn' + (p.danger ? ' gsp-danger' : ''), key: p.id },
            h('div', { className: 'gsp-prop-head' },
              h('div', { style: { minWidth: 0 } },
                h('div', { className: 'gsp-prop-title' }, h(GspIcon, { name: 'sparkles', size: 14 }), ' ', fmt(t, 'proposal.action.title') + ' · ' + ((p.plan && (gitMode && p.plan.titleGit ? p.plan.titleGit : p.plan.title)) || p.actionKey || '')),
                h('div', { className: 'gsp-prop-sub' }, p.reason ? fmt(t, 'proposal.action.reason', { text: p.reason }) : '')),
              h('span', { style: { flex: 1 } }),
              h('button', { className: 'gsp-btn gsp-ghost gsp-small', onClick: () => onDismiss(p.id), 'aria-label': fmt(t, 'proposal.close') }, h(GspIcon, { name: 'close', size: 14 }))),
            p.plan?.token && p.plan?.scope ? h('div', { className: 'gsp-note' }, saveScope(t, p.plan), savePaths(p.plan.paths)) : null,
            scripts.length > 0
              ? h('div', { className: 'gsp-prop-body' },
                h('div', { className: 'gsp-prop-reason' }, fmt(t, 'proposal.action.cmd')),
                h('div', { className: 'gsp-ai-custom' }, scripts.map(s => '$ ' + s).join('\n')))
              : null,
            p.danger ? h('div', { className: 'gsp-err' }, fmt(t, 'proposal.action.danger')) : null,
            h('div', { className: 'gsp-prop-actions' },
              h('button', {
                className: 'gsp-btn gsp-small gsp-tone-ai',
                onClick: () => p.needInput ? onOpenAction(p) : onApplyAction(p),
              }, h(GspIcon, { name: p.needInput ? 'chevron' : 'check', size: 14 }), tl(t, gitMode, p.needInput ? 'proposal.action.needInput' : 'proposal.action.apply')),
              h('button', { className: 'gsp-btn gsp-small gsp-prop-ignore', onClick: () => onDismiss(p.id) }, fmt(t, 'proposal.action.ignore'))))
        })))
    }

    function DetailBar({ backLabel, title, onBack, right }) {
      return h('div', { className: 'gsp-subbar' },
        h('button', { type: 'button', className: 'gsp-text-btn', onClick: onBack }, h(GspIcon, { name: 'arrow', direction: 'left', size: 14 }), backLabel),
        h('strong', { className: 'gsp-subbar-title' }, title), right)
    }

    function FilesPanel({ id, t, gitMode, snap, showChangedOnly, onToggleChanged, selected, treeCtx, onStart, onOpenStash, onStashUnselected, latest, onOpenLatest }) {
      const hasSel = !!(selected && selected.size > 0)
      // status may report only an ignored parent for files picked in an expanded directory.
      const hasIgnored = hasSel && (snap?.entries || []).some(e => e.ignored &&
        (selected.has(e.path) || (e.dir && [...selected].some(p => p.startsWith(e.path + '/')))))
      const ignoredHint = hasIgnored ? fmt(t, 'home.files.ignoredHint') : undefined
      const summary = (snap && snap.summary) || {}
      // Git 可能把多个新文件合成一条目录记录，不能用记录数减去已选文件数。
      const rest = hasSel ? stashPicked(stashChangedEntries(snap), selected) : []
      const root = (snap && snap.tree) || { children: [] }
      const count = showChangedOnly ? summary.changed || 0 : root.summary?.files
      const shown = showChangedOnly ? pruneChanged(root) : root
      const rows = shown && shown.children && shown.children.length > 0
        ? shown.children.map(c => renderTreeNode(c, 0, treeCtx))
        : [h('div', { className: 'gsp-empty', key: 'empty' },
          h('p', null, fmt(t, summary.changed > 0 ? 'tree.empty' : 'home.files.none')))]
      const toggle = h('div', { className: 'gsp-toggleset' },
        h('button', {
          className: 'gsp-viewbtn' + (showChangedOnly ? ' gsp-on' : ''),
          'aria-pressed': showChangedOnly, onClick: () => onToggleChanged(true),
        }, tl(t, gitMode, 'tree.viewChanged')),
        h('button', {
          className: 'gsp-viewbtn' + (!showChangedOnly ? ' gsp-on' : ''),
          'aria-pressed': !showChangedOnly, onClick: () => onToggleChanged(false),
        }, tl(t, gitMode, 'tree.viewAll')))

      return h('section', { className: 'gsp-files', id },
        h('div', { className: 'gsp-files-head' },
          h('strong', null, fmt(t, 'bench.files')),
          Number.isFinite(count) ? h('span', { className: 'gsp-chip' }, count) : null,
          h('span', { className: 'gsp-hub-diff' }, h('span', { className: 'gsp-hero-add' }, '+' + (snap.stats?.adds || 0)),
            h('span', { className: 'gsp-hero-del' }, '−' + (snap.stats?.dels || 0))), toggle),
        h('div', { className: 'gsp-files-ctx' },
          hasSel
            ? h('div', { className: 'gsp-batchbar' },
              h('span', { className: 'gsp-batchbar-n' }, tl(t, gitMode, 'home.files.ready', { n: selected.size })),
              h('button', { className: 'gsp-btn gsp-tone-save', onClick: () => onStart('stage', {}) }, tl(t, gitMode, 'home.files.stage')),
              h('button', { className: 'gsp-btn gsp-tone-neutral', onClick: () => onStart('unstage', {}) }, tl(t, gitMode, 'home.files.unstage')),
              h('button', { className: 'gsp-btn gsp-tone-warn', disabled: hasIgnored, title: ignoredHint, onClick: () => onStart('restore', {}) }, tl(t, gitMode, 'home.files.restore')),
              h('button', { className: 'gsp-btn gsp-tone-danger', disabled: hasIgnored, title: ignoredHint, onClick: () => onStart('discard', {}) }, tl(t, gitMode, 'home.files.discard')),
              onStashUnselected && (rest.length
                ? h('button', { className: 'gsp-btn gsp-tone-neutral', onClick: onStashUnselected }, tl(t, gitMode, 'home.files.stashRest'))
                : h('span', { className: 'gsp-note' }, fmt(t, 'home.files.stashEmpty'))))
            : null),
        h('div', { className: 'gsp-file-tree' }, rows),
        h('div', { className: 'gsp-files-foot' },
          h('button', { className: 'gsp-text-btn', onClick: onOpenStash }, h(GspIcon, { name: 'stash', size: 12 }), tl(t, gitMode, 'home.files.smallStash')),
          !hasSel && onStashUnselected && summary.changed > 0 ? h('button', { className: 'gsp-text-btn', onClick: onStashUnselected }, tl(t, gitMode, 'home.files.stashRest')) : null),
        latest?.subject ? h('button', { type: 'button', className: 'gsp-hub-latest', onClick: () => onOpenLatest(latest.hash) }, h('span', null, fmt(t, 'hub.latest')),
          h('span', { className: 'gsp-hub-subject', title: latest.subject }, latest.subject),
          latest.date ? h('time', { dateTime: latest.date, title: latest.date }, shortDate(latest.date)) : null, h(GspIcon, { name: 'chevron', size: 12 })) : null)
    }

    function SettingsPanel({ t, gitMode, autoCp, onToggleAutoCp, commitStyle, commitStyleCustom, onSaveStyle, onOpenRepo, onStart, onBack, backLabel, onRefresh, refreshing }) {
      const entry = (label, hint, onClick, tone) => h('button', {
        className: 'gsp-set-row' + (tone ? ' gsp-tone-' + tone : ''),
        onClick,
      },
      h('span', null,
        h('span', { className: 'gsp-tile-main', style: { fontSize: 13 } }, label),
        h('div', { className: 'gsp-set-hint' }, hint)),
      h(GspIcon, { name: 'chevron', className: 'gsp-branch-go', size: 14 }))

      return h('div', { className: 'gsp-subpage' },
        h(DetailBar, { title: tl(t, gitMode, 'home.page.settings'), backLabel, onBack,
          right: h('button', { className: 'gsp-text-btn', disabled: refreshing, onClick: onRefresh, title: fmt(t, 'common.refresh'), 'aria-label': fmt(t, 'common.refresh') }, h(GspIcon, { name: 'refresh', size: 14 })) }),
        h('div', { className: 'gsp-body' },
          h('div', { className: 'gsp-set-card' },
            h('label', { className: 'gsp-set-row', style: { cursor: 'pointer' } },
              h('span', null,
                h('span', { className: 'gsp-tile-main', style: { fontSize: 13 } }, fmt(t, 'home.settings.autoTitle')),
                h('div', { className: 'gsp-set-hint' }, fmt(t, 'home.settings.autoHint'))),
              h('input', {
                type: 'checkbox', checked: !!autoCp,
                onChange: () => onToggleAutoCp(!autoCp),
              }))),
          h('div', { className: 'gsp-set-card' },
            h('div', null,
              h('span', { className: 'gsp-tile-main', style: { fontSize: 13 } }, fmt(t, 'style.title')),
              h('div', { className: 'gsp-set-hint' }, fmt(t, 'style.hint'))),
            h(CommitStylePicker, {
              t, style: commitStyle, custom: commitStyleCustom, onSave: onSaveStyle,
            })),
          h('div', { className: 'gsp-set-card' },
            entry(fmt(t, 'home.settings.identity'), fmt(t, 'home.settings.identityHint'), () => onStart('setIdentity', {})),
            entry(fmt(t, 'home.settings.remote'), fmt(t, 'home.settings.remoteHint'), () => onStart('setRemote', {})),
            entry(fmt(t, 'home.settings.repo'), fmt(t, 'home.settings.repoHint'), () => onOpenRepo()))))
    }

    function GitSavePointPanel(props) {
      const t = (props && props.t) || fallbackT
      const sessionId = props && props.gspSessionId
      const st = useSavePointStore(sessionId)
      const api2 = useMemo(() => makeApi(sessionId), [sessionId])
      const [modeState, setModeState] = useState(() => ({
        globalMode: readModePreference(),
        pageModeOverride: null,
      }))
      const [showChangedOnly, setShowChangedOnly] = useState(true)
      const [section, setSection] = useState('workspace')
      const [historyHash, setHistoryHash] = useState(null)
      const [detail, setDetail] = useState(null)
      const [vault, setVault] = useState('stash')
      const [menu, setMenu] = useState(null)
      const [draft, setDraft] = useState({ text: '', mode: 'auto' })
      const view = detail || section
      const [guardId, setGuardId] = useState(null)
      const gitMode = resolveMode(modeState) === 'git'
      // 所有页面跳转都走这里：进入任何新页面都丢掉上一页的临时模式。
      const setView = useCallback((next, hash = null) => {
        if (next === 'history') setHistoryHash(hash)
        setGuardId(null)
        setModeState(state => resetPageMode(state))
        setMenu(null)
        if (PRIMARY_VIEWS.includes(next)) { setSection(next); setDetail(null) }
        else setDetail(next)
      }, [])
      const [reviewId, setReviewId] = useState(null)
      const [diffPath, setDiffPath] = useState(null)
      const [diffMode, setDiffMode] = useState('worktree')
      const [diffResult, setDiffResult] = useState(null)
      const [diffRevision, setDiffRevision] = useState(0)
      const currentPage = useRef(null)
      currentPage.current = { view, diffPath }
      const [expanded, setExpanded] = useState(() => new Set())
      const [lazy, setLazy] = useState(() => new Map())
      const [selected, setSelected] = useState(() => new Set())
      const [flow, setFlow] = useState(null)
      const planRequest = useRef(0)
      const [vaultRefresh, setVaultRefresh] = useState(0)
      const [result, setResult] = useState(null)
      const [agentNote, setAgentNote] = useState(null)
      const selectedRef = useRef(selected)
      selectedRef.current = selected

      const snap = st.snap
      const rootKey = (snap && snap.root) || ''
      const refresh = useCallback(() => trackRequest(st, 'refresh', {}, 'busy.read',
        () => refreshSnapshot(sessionId, 'manual')), [st, sessionId])
      const switchMode = (mode) => {
        const isGlobal = view === 'settings'
        if (isGlobal) saveModePreference(mode)
        setModeState(state => pickMode(state, mode, isGlobal))
      }
      // 仓库换了才清缓存：8 秒轮询的新快照（timestamp 变化）不再打断展开状态。
      const scope = JSON.stringify([sessionId, rootKey])
      const prevRoot = useRef(scope)
      const switchingRepo = prevRoot.current !== scope
      useEffect(() => {
        if (prevRoot.current === scope) return
        prevRoot.current = scope
        setDraft({ text: '', mode: 'auto' })
        setReviewId(null)
        setVault('stash')
        setSafety(null)
        setSafetyError('')
        setExpanded(new Set())
        setLazy(new Map())
        setSelected(new Set())
        setDiffPath(null)
        setAgentNote(null)
        setFlow(null)
        setResult(null)
        setView('workspace')
      }, [scope, setView])

      const recoveryId = snap?.summary?.changed > 0 ? st.latestAgentRecovery?.id : null
      useEffect(() => { setGuardId(null) }, [sessionId, rootKey, recoveryId])
      const openHome = st.openHome
      useEffect(() => {
        if (!openHome) return
        if (st.openHome === openHome) st.openHome = null
        if (openHome.root !== rootKey) return
        setView('workspace')
        if (openHome.review && openHome.root === rootKey && st.proposals?.length) { setReviewId(null); setView('proposals') }
        if (openHome.safety) {
          setSafety(prev => prev?.token === openHome.safety.token ? prev : openHome.safety)
          setSafetyError('')
        }
        setFlow(null)
        setResult(openHome.result || null)
        if (openHome.root === rootKey && openHome.recoveryId && openHome.recoveryId === recoveryId) {
          setGuardId(recoveryId)
        }
      }, [st, openHome, rootKey, recoveryId, setView])

      // 即使版本号、增删统计都不变，轮询也可能读到新的文件内容。
      // 同一文件后台更新时保留滚动容器与输入框，换文件或模式时不复用正文。
      const revision = st.revision
      const diffKey = JSON.stringify([scope, diffPath, diffMode])
      const diff = diffResult?.key === diffKey ? diffResult.diff : null
      useEffect(() => {
        if (switchingRepo || view !== 'diff' || !diffPath) return undefined
        let alive = true
        api2('fileDiff', { path: diffPath, mode: diffMode }).then(out => {
          if (!alive || st.revision !== revision) return
          setDiffResult({ key: diffKey, revision, diff: out?.ok && out.diff
            ? out.diff : { error: 'api', plain: readErrorText(t, readFailure(out)) } })
        })
        return () => { alive = false }
      }, [view, diffKey, diffRevision, revision, api2])

      const openFile = useCallback((node) => {
        setDiffResult(null)
        setDiffMode(node.staged && !node.unstaged ? 'staged' : 'worktree')
        setDiffPath(node.path)
        setView('diff')
      }, [setView])

      const loadDir = useCallback(async (node) => {
        const request = {}
        setLazy(prev => {
          const next = new Map(prev)
          next.set(node.path, { revision, request, loading: true, children: prev.get(node.path)?.children })
          return next
        })
        const out = await api2('expandDir', { dir: node.path })
        if (st.revision !== revision) return
        const files = out?.ok && !out.result?.error && out.result?.files
        const entry = Array.isArray(files)
          ? { revision, children: buildSubTree(files, node.path) }
          : { revision, error: readErrorText(t, readFailure(out?.result || out)) }
        setLazy(prev => {
          if (prev.get(node.path)?.request !== request) return prev
          const next = new Map(prev)
          next.set(node.path, entry)
          return next
        })
      }, [api2, st, revision])

      // 只读取文件树里实际展开的懒加载目录。折叠目录下次展开再读。
      useEffect(() => {
        if (switchingRepo || view !== 'workspace' || !expanded.size) return
        function visit(parent) {
          for (const node of parent?.children || []) {
            if (node.type !== 'dir' || !expanded.has(node.path)) continue
            if (!node.collapsed) visit(node)
            else if (lazy.get(node.path)?.revision !== revision) loadDir(node)
          }
        }
        visit(snap?.tree)
      }, [view, revision, expanded, loadDir])

      const toggleDir = useCallback((node) => {
        const isOpen = expanded.has(node.path)
        setExpanded(prev => {
          const next = new Set(prev)
          if (next.has(node.path)) next.delete(node.path)
          else next.add(node.path)
          return next
        })
        if (isOpen) return // 收起不需要拉取
        const cached = lazy.get(node.path)
        if (node.collapsed && (cached?.revision !== revision || cached.error)) loadDir(node)
      }, [expanded, lazy, loadDir, revision])

      const pickFile = useCallback((path) => {
        setSelected(prev => {
          const next = new Set(prev)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          return next
        })
      }, [])

      const onMutated = useCallback(() => {
        setSelected(new Set())
        refreshSnapshot(sessionId, 'mutation')
      }, [sessionId])

      const executeAction = useCallback(async (actionKey, input, afterRemote, previewScripts, approval) => {
        const root = st.snap?.root
        setFlow(f => (f ? { ...f, busy: true } : f))
        const out = await api2('execute', { actionKey, input, confirmed: true, previewScripts, ...approval })
        if (st.snap?.root !== root) return
        if (afterRemote && out?.ok && out.result?.ok) {
          if (afterRemote.input?.force || afterRemote.input?.branchName) {
            setFlow(null)
            return startAction(afterRemote.actionKey, afterRemote.input)
          }
          return executeAction(afterRemote.actionKey, afterRemote.input)
        }
        if (out && out.needInput) {
          if ((actionKey === 'sync' || actionKey === 'push') && out.plan && out.plan.error === 'need-remote') {
            setFlow(needRemoteFlow(t, actionKey, input))
            return
          }
          setFlow(f => ({
            ...(f || {}), actionKey, input,
            plan: out.plan, needInput: true, missing: out.missing || [], busy: false,
          }))
          return
        }
        setFlow(null)
        setResult({ ...(out || {}), _actionKey: actionKey, _input: input, _afterRemote: afterRemote })
        if (!out?.ok && (DRAFT_ACTIONS[actionKey] || actionKey === 'stash')) setVaultRefresh(n => n + 1)
        if (out && out.ok && out.result && out.result.ok) {
          if (actionKey === 'stash' || actionKey === 'stashPop' || actionKey === 'stashApply' || actionKey === 'stashDrop') {
            setVaultRefresh(n => n + 1)
          }
          if (out.snapshot) applySnapshot(sessionId, out.snapshot, out.version, out.config, st.proposals, st.latestAgentRecovery)
          onMutated()
          const cmds = ((out && out.logs) || []).map(l => l && l.cmd).filter(Boolean)
          if (cmds.length) setEcho(rollbackStep(t, out.plan, cmds.at(-1)))
        }
        else refreshSnapshot(sessionId, 'after-execute')
        if (actionKey === 'save' && out?.result?.ok && input.message) {
          setDraft(prev => prev.text.trim() === input.message ? { text: '', mode: 'auto' } : prev)
        }
        return out
      }, [api2, sessionId, onMutated, st])

      const prepareAction = useCallback(async (actionKey, input, nlQuery) => {
        const request = ++planRequest.current
        const root = st.snap?.root
        setResult(null)
        const out = await api2('plan', { actionKey, input: previewInput(t, actionKey, input) })
        if (st.snap?.root !== root || request !== planRequest.current) return
        if (DRAFT_ACTIONS[actionKey] && out?.plan && !out.plan.ok) {
          setFlow(null)
          setVaultRefresh(n => n + 1)
          setResult({ ok: false, _preview: true, error: out.plan.error, message: out.plan.message })
          return
        }
        if (!out || !out.ok) {
          setResult({ ok: false, _preview: true, result: {}, logs: [], error: (out && out.error) || { message: 'plan failed' } })
          return out
        }
        if ((actionKey === 'sync' || actionKey === 'push') && out.needInput && out.plan && out.plan.error === 'need-remote') {
          // 还没配远程仓库：先教用户拿到地址，而不是丢一句报错。
          setFlow(needRemoteFlow(t, actionKey, input))
          return out
        }
        let hint = null
        if (actionKey === 'switchBranch') {
          const hOut = await api2('branchSwitchHint', { branchName: input.branchName })
          if (st.snap?.root !== root || request !== planRequest.current) return
          hint = (hOut && hOut.hint) || null
          if (!input.mode) input.mode = hint && hint.dirty ? 'stash' : 'carry'
        }
        if (!nlQuery && IMMEDIATE.has(actionKey) && !out.needInput && !out.danger) {
          await executeAction(actionKey, input)
          return
        }
        setFlow({
          actionKey, input: DRAFT_ACTIONS[actionKey] ? out.plan.input : input, nlQuery,
          plan: out.plan, danger: out.danger, tutor: out.tutor,
          needInput: out.needInput, missing: out.missing || [], busy: false, hint,
        })
      }, [api2, executeAction, st, t])

      const startAction = useCallback((actionKey, values = {}, nlQuery) => {
        const input = { ...values }
        if (!input.paths && ['revert', 'discard', 'restore', 'unstage', 'stage'].includes(actionKey)) {
          input.paths = [...selectedRef.current]
        }
        return trackRequest(st, 'prepareAction', { actionKey, input }, 'busy.plan', () => prepareAction(actionKey, input, nlQuery))
      }, [st, prepareAction])

      const [echo, setEcho] = useState(null)
      useEffect(() => {
        if (!echo) return undefined
        const timer = setTimeout(() => setEcho(null), 12000)
        return () => clearTimeout(timer)
      }, [echo])

      // ── 存档前安检：先扫一遍待提交文件，命中风险就拦下来问用户 ──────────────
      const [safety, setSafety] = useState(null)
      const [safetyBusy, setSafetyBusy] = useState(false)
      const [safetyError, setSafetyError] = useState('')
      const paneRef = useRef(null)
      useEffect(() => {
        if (paneRef.current) paneRef.current.scrollTop = 0
      }, [view, vault, scope, flow?.actionKey, safety])
      useEffect(() => {
        if (guardId) paneRef.current?.querySelector('.gsp-guard-confirm')?.scrollIntoView({ block: 'nearest' })
      }, [guardId])
      const runSave = useCallback((input, approval) => executeAction('save', input, null, undefined, approval), [executeAction])
      const checkSafety = useCallback(async (input, expectedToken = snap?.summary?.saveToken) => {
        setResult(null)
        const out = await checkQuickSave(api2, expectedToken, t)
        if (st.snap?.root !== rootKey) return null
        if (!out.ok) {
          setFlow(null)
          st.notice = { root: rootKey, label: 'busy.save', failed: true, text: out.message }
          notify(st)
          await refreshSnapshot(sessionId, 'save-check')
          return out
        }
        if (out.safe) return runSave(input, { token: out.token })
        setSafety({ ...out, input })
        setSafetyError('')
        return null
      }, [api2, runSave, st, snap, rootKey, sessionId, t])
      const ignoreWarnings = useCallback(async () => {
        if (!safety?.token || safety.payload || safetyBusy) return
        const root = st.snap?.root
        setSafetyBusy(true)
        setSafetyError('')
        const out = await api2('ignoreSaveWarnings', { token: safety.token })
        if (checkedSave(out) && st.snap?.root === root) await refreshSnapshot(sessionId, 'gitignore')
        setSafetyBusy(false)
        if (st.snap?.root !== root) return null
        if (!checkedSave(out)) {
          setSafetyError(fmt(t, 'safety.failed', { msg: out?.message || out?.error?.message || fmt(t, 'safety.unavailable') }))
          return out
        }
        setSafety(null)
        st.notice = { root, key: 'safety.ignored' }
        notify(st)
        if (flow?.actionKey === 'save') return startAction('save', safety.input)
        return out
      }, [api2, safety, safetyBusy, sessionId, st, t, flow, startAction])
      const onQuickSave = useCallback(() => checkSafety({}), [checkSafety])

      // ── Agent 协同：派发任务、提议队列动作、恢复点护栏 ─────────────────────
      const proposals = Array.isArray(st.proposals) ? st.proposals : []
      const latestAgentRecovery = st.latestAgentRecovery || null
      const getSession = useCallback(() => ctxRef.current?.sessions?.binding?.(sessionId)?.session, [sessionId])
      const canSend = !!sessionId && typeof getSession()?.prompt === 'function'
      const aiAvailable = canSend && st.aiAvailable
      const task = st.saveTask
      useEffect(() => {
        if (!task || !['sending', 'waiting'].includes(task.phase)) return undefined
        const timer = setTimeout(() => {
          if (st.saveTask !== task) return
          task.phase = 'delayed'
          notify(st)
        }, Math.max(0, task.startedAt + 60000 - Date.now()))
        return () => clearTimeout(timer)
      }, [st, task, task?.phase])

      const sendAgentTask = useCallback(async (kind, extra) => {
        const save = kind === 'smartSave'
        if (save && ['sending', 'waiting'].includes(st.saveTask?.phase)) return
        const current = { phase: 'sending', startedAt: Date.now() }
        if (save) {
          st.saveTask = current
          setFlow(null)
          setResult(null)
          setView('workspace')
          notify(st)
        }
        setAgentNote(null)
        const inScope = () => st.snap?.root === rootKey && (!save || st.saveTask === current)
        const out = await triggerAgentTask(api2, kind, extra, {
          sessionId, cwd: st.cwd, getSession,
          onPrepared(prepared) {
            if (!inScope()) return false
            current.requestId = prepared.requestId
            return true
          },
        })
        if (!inScope()) return out
        const error = out.error?.code || out.error
        const reasonKey = { 'no-session': 'agent.noSession', 'no-receipt': 'agent.noReceipt', 'scope-changed': 'agent.scopeChanged' }[error]
        const text = out.ok ? '' : reasonKey ? fmt(t, reasonKey)
          : fmt(t, 'agent.deliveryFailed', { reason: out.message || out.error?.message || error })
        if (save) {
          current.phase = out.ok ? (current.phase === 'delayed' ? 'delayed' : 'waiting') : 'failed'
          current.text = text
          notify(st)
        } else {
          setAgentNote({ ok: out.ok, root: rootKey, sessionId, requestId: out.requestId,
            text: text || fmt(t, kind === 'smartConflict' ? 'agent.queued' : 'agent.chatSent') })
        }
        return out
      }, [api2, t, rootKey, sessionId, st, getSession])

      const runAgentTask = useCallback((kind, extra = {}) => kind === 'smartSave'
        ? sendAgentTask(kind, extra)
        : trackRequest(st, 'sendAgentTask', { kind, ...extra }, 'busy.ai', () => sendAgentTask(kind, extra)),
      [st, sendAgentTask])

      // 没有可注入会话（或交付失败）时，退回「复制 Prompt 给任意 AI」的降级路径。
      const previewAgentTask = useCallback(async (kind, extra = {}) => {
        setAgentNote(null)
        const out = await api2('agentTask', { kind, ...extra, preview: true })
        if (out && out.ok && out.prompt) {
          setAgentNote({ ok: true, root: rootKey, sessionId, text: fmt(t, 'agent.previewReady'), prompt: out.prompt })
          return out
        }
        setAgentNote({ ok: false, root: rootKey, sessionId, text: fmt(t, 'agent.previewFailed') })
        return out
      }, [api2, t, rootKey, sessionId])

      const askContext = useCallback((question, where) => {
        const at = where || 'home'
        const ctx = {
          question: String(question == null ? '' : question),
          view: at,
          branch: st.snap?.branch || '',
          selectedFiles: Array.from(selectedRef.current),
        }
        if (at === 'diff' && diff && diff.text) ctx.diffSnippet = diff.text
        if (!canSend) return previewAgentTask('askContext', ctx)
        const run = runAgentTask('askContext', ctx)
        Promise.resolve(run).then(out => {
          const code = out && !out.ok && (out.error && out.error.code || out.error)
          if (code === 'tool-unavailable' || code === 'no-session') previewAgentTask('askContext', ctx)
        })
        return run
      }, [st, canSend, runAgentTask, previewAgentTask, diff])

      const refineProposal = useCallback((payload) => {
        const run = canSend ? runAgentTask('refineProposal', payload) : previewAgentTask('refineProposal', payload)
        return Promise.resolve(run).then(out => {
          const code = out && !out.ok && (out.error && out.error.code || out.error)
          if (code === 'tool-unavailable') return previewAgentTask('refineProposal', payload)
          return out
        })
      }, [canSend, runAgentTask, previewAgentTask])

      // 新 AI 功能（战报 / 多步拆解）：没会话或工具不可用时，自动降级成可复制 Prompt。
      const aiTask = useCallback((kind, extra = {}) => {
        if (!canSend) return previewAgentTask(kind, extra)
        const run = runAgentTask(kind, extra)
        Promise.resolve(run).then(out => {
          const code = out && !out.ok && (out.error && out.error.code || out.error)
          if (code === 'tool-unavailable' || code === 'no-session') previewAgentTask(kind, extra)
        })
        return run
      }, [canSend, runAgentTask, previewAgentTask])

      const explainProposal = useCallback((p) => {
        if (!p || !p.path) return null
        return askContext(fmt(t, 'proposal.refine.explainQ', { path: p.path }), 'files')
      }, [askContext, t])

      const copyPrompt = useCallback((text) => {
        const value = String(text || '')
        const done = () => setAgentNote(n => (n && n.prompt ? { ...n, text: fmt(t, 'agent.previewCopied') } : n))
        const failed = () => setAgentNote(n => (n && n.prompt ? { ...n, text: fmt(t, 'agent.copyFail') } : n))
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(value).then(done, failed)
            return
          }
        } catch (err) { /* 降级到失败提示 */ }
        failed()
      }, [t])

      const outcome = (out, actionKey, input) => {
        const failed = out && out.failed
        const errorText = (failed && (failed.error || failed.message)) || out?.message || out?.result?.error || out?.error?.message || out?.error || ''
        return {
          ...(out || {}),
          ok: !!(out && out.ok),
          result: { ...((out && out.result) || {}), ok: !!(out && out.ok), error: errorText, needsConfig: !!(out && out.needsConfig) },
          logs: (out && out.logs) || [],
          _actionKey: actionKey || null,
          _input: input || null,
        }
      }

      const dismissProposal = useCallback(async (id) => {
        const out = await api2('dismissProposal', { id })
        if (out && Array.isArray(out.proposals)) {
          st.proposals = out.proposals
          if (id === reviewId) setReviewId(null)
          if (!out.proposals.length) setDetail(current => current === 'proposals' ? null : current)
          notify(st)
        }
        refreshSnapshot(sessionId, 'proposal-dismiss')
        return out
      }, [api2, sessionId, st, reviewId])

      const proposalRisk = useCallback((out, payload) => {
        if (out?.error !== 'save-risk' || !out.token || !out.warnings?.length) return false
        setResult(null)
        const plan = st.proposals.find(p => p.id === payload.id)?.plan
        setSafety({ paths: plan?.paths, scope: plan?.scope, input: payload.input, ...out, payload })
        setSafetyError('')
        return true
      }, [st])

      const applyCommits = useCallback(async (payload) => {
        const root = st.snap?.root
        let out
        try {
          out = await api2('applyCommitProposal', payload)
        } catch (err) {
          out = { ok: false, message: fmt(t, 'agent.verifyResult', { reason: err?.message || '' }) }
        }
        if (st.snap?.root !== root || proposalRisk(out, payload)) return out
        if (out?.snapshot && Array.isArray(out.remaining)) {
          const remaining = out.remaining
          const updated = st.proposals.filter(p => p.id !== payload.id || remaining.length)
            .map(p => p.id === payload.id ? { ...p, groups: remaining } : p)
          applySnapshot(sessionId, out.snapshot, out.version, out.config, updated, st.latestAgentRecovery)
        }
        refreshSnapshot(sessionId, 'proposal-commits')
        setResult(outcome(out, 'applyCommitProposal', payload))
        if (out?.ok && !out.remaining?.length && !st.proposals.length) setDetail(current => current === 'proposals' ? null : current)
        return out
      }, [api2, sessionId, st, t])

      const afterConflict = useCallback(out => {
        if (st.snap?.root !== rootKey) return
        setAgentNote(note => note?.conflict ? null : note)
        if (out?.snapshot || Array.isArray(out?.proposals)) {
          applySnapshot(sessionId, out.snapshot || st.snap, out.version, out.config,
            out.proposals || st.proposals, st.latestAgentRecovery)
        }
        if (currentPage.current.view === 'diff' && currentPage.current.diffPath === out?.path) setDiffRevision(n => n + 1)
        if (out?.written || out?.staged) onMutated()
        else refreshSnapshot(sessionId, 'conflict')
      }, [st, rootKey, sessionId, onMutated])

      const applyFromTray = useCallback(async (payload) => {
        const out = await api2('applyConflictProposal', payload)
        if (st.snap?.root !== rootKey) return out
        afterConflict(out)
        setAgentNote({ ok: out.ok, root: rootKey, sessionId, conflict: true, text: payload.path + ' · ' + conflictStatus(t, out) })
        if (currentPage.current.view === 'proposals' && (out.retryToken || (out.written && out.remaining > 0))) {
          setDiffMode('worktree')
          setDiffPath(payload.path)
          setView('diff')
        }
        return out
      }, [api2, st, rootKey, sessionId, t, afterConflict, setView])

      const applyAction = useCallback(async (payload) => {
        const root = st.snap?.root
        const out = await api2('applyActionProposal', payload)
        if (st.snap?.root !== root || proposalRisk(out, payload)) return out
        if (out?.error === 'stale-stash' || out?.error === 'stale-plan' || out?.plan?.action === 'stash' || DRAFT_ACTIONS[out?.plan?.action] || out?.result?.code === 'stale-stash') {
          setFlow(null)
          setVaultRefresh(n => n + 1)
        }
        if (out && out.needInput) {
          const p = proposals.filter(x => x.id === payload.id)[0]
          if (p) openProposalAction(p)
          return out
        }
        if (out && out.result && out.result.ok) {
          setFlow(null)
          setAgentNote({ ok: true, text: fmt(t, 'agent.actionDone') })
        }
        if (out && out.snapshot) applySnapshot(sessionId, out.snapshot, out.version, out.config)
        refreshSnapshot(sessionId, 'proposal-action')
        setResult(outcome(out, 'applyActionProposal', payload))
        return out
      }, [api2, sessionId])

      const openProposalAction = useCallback(async (p) => {
        const request = ++planRequest.current
        setResult(null)
        const input = { ...(p.actionKey === 'stash' || DRAFT_ACTIONS[p.actionKey] ? p.plan?.input : p.input) }
        const out = await trackRequest(st, 'proposalPlan', { id: p.id }, 'busy.plan',
          () => api2('plan', { actionKey: p.actionKey, input }))
        if (!out?.ok || request !== planRequest.current || st.snap?.root !== rootKey) return
        setFlow({
          actionKey: p.actionKey, input,
          plan: (out && out.plan) || p.plan || {},
          danger: (out && out.danger) || p.danger || null,
          needInput: true, missing: (out && out.missing) || p.missing || [],
          busy: false, hint: null, proposalId: p.id,
        })
      }, [api2, st, rootKey])

      const appendGitignore = useCallback(async (patterns) => {
        const out = await api2('appendGitignore', { patterns })
        if (out && out.ok) refreshSnapshot(sessionId, 'gitignore')
        return out
      }, [api2, sessionId])

      // 急救条「发给 AI 诊断」：把当前异常状态连同白话说明一起递给会话里的 AI。
      const diagnoseRescue = useCallback(async (mode) => {
        const out = await api2('diagnose', {
          kind: 'error',
          raw: 'Git Save Point 急救条：仓库当前 headState=' + String(mode || '') + '。',
          plain: mode === 'detached' ? '当前 HEAD 游离，不在任何分支上。' : '合并/变基/拣选停在半路，尚未完成。',
          action: mode === 'detached' ? '新建分支接管当前进度' : '继续或带备份取消未完成的操作',
        })
        setAgentNote({
          ok: !!(out && out.ok && out.injected),
          text: out && out.ok && out.injected ? fmt(t, 'agent.chatSent') : fmt(t, 'agent.noSession'),
        })
        return out
      }, [api2, t])

      // 只收起未勾选的文件：其余改动原样留在工作区。
      const stashUnselected = useCallback(() => {
        const picked = selectedRef.current
        const root = st.snap?.root
        return trackRequest(st, 'stashUnselected', { picked: [...picked] }, 'busy.plan', async () => {
          const files = []
          for (const entry of stashChangedEntries(st.snap)) {
            if (!entry.dir) { files.push(entry); continue }
            const out = await api2('expandDir', { dir: entry.path })
            if (st.snap?.root !== root) return
            if (!out?.ok || !out.result?.files?.length || picked !== selectedRef.current) {
              return { ok: false, message: out?.error?.message || fmt(t, 'home.files.stashChanged') }
            }
            for (const file of out.result.files) {
              if (!file.dir && !file.ignored && file.state !== 'clean') files.push(file)
            }
          }
          const paths = stashPicked(files, picked).map(e => e.path)
          if (!paths.length) return { ok: false, message: fmt(t, 'home.files.stashEmpty') }
          return startAction('stash', { paths, message: fmt(t, 'home.files.stashMessage') })
        })
      }, [st, api2, startAction, t])

      const restoreAgentRecovery = useCallback(async (recovery) => {
        const root = st.snap?.root
        const out = await api2('restoreRecovery', { id: recovery.id, agentTurn: true })
        if (st.snap?.root !== root) return
        if (out && out.snapshot) applySnapshot(sessionId, out.snapshot, out.version, out.config)
        if (out && out.ok) {
          setAgentNote({ ok: true, text: [fmt(t, 'agent.restored'), retainedNotice(t, out.applied)].filter(Boolean).join(' ') })
          onMutated()
        } else {
          const stale = out?.error === 'stale-agent-recovery'
          const message = stale ? fmt(t, 'home.guard.uncertain') : [
            out?.applied?.reason || out?.message || fmt(t, 'agent.restoreFailed'),
            out?.applied?.stage === 'prune' && retainedNotice(t, { writeback: out.applied.writeback }),
          ].filter(Boolean).join(' ')
          setAgentNote({ ok: false, text: message })
          setResult(outcome({ ...out, message }, 'restoreRecovery', { id: recovery.id }))
          refreshSnapshot(sessionId, 'recovery')
        }
        return out
      }, [api2, sessionId, onMutated, st, t])

      const onCardInput = useCallback(async (patch) => {
        if (SYNC_ACTIONS.has(flow?.actionKey) || flow?.actionKey === 'stash') {
          if (flow.busy) return
          const request = ++planRequest.current
          const input = { ...flow.input, ...patch }
          if (patch.force !== undefined && !input.branchName && flow.plan?.target) input.branchName = flow.plan.target.branchName
          const actionKey = flow.actionKey
          setFlow({ ...flow, input, plan: null, danger: null, previewing: true })
          // 输入文字时合并连续按键，避免为每个字符启动一轮 Git 探测。
          if (patch.message !== undefined || patch.branchName !== undefined) await new Promise(resolve => setTimeout(resolve, 220))
          if (request !== planRequest.current || st.snap?.root !== rootKey) return
          const out = await api2('plan', { actionKey, input: previewInput(t, actionKey, input) })
          if (request !== planRequest.current || st.snap?.root !== rootKey) return
          setFlow(f => f?.input === input ? { ...f, previewing: false,
            plan: out?.ok ? out.plan : null, danger: out?.danger, needInput: out?.needInput } : f)
          return
        }
        setFlow(f => (f ? {
          ...f, input: { ...(f.input || {}), ...patch },
          plan: patch.branchName !== undefined && f.plan?.error === 'invalid-branch-name' ? null : f.plan,
        } : f))
      }, [flow, api2, st, rootKey, t])

      // switchBranch 的模式/分支变化后重算计划，让命令预览与真正执行保持一致。
      useEffect(() => {
        if (!flow || flow.actionKey !== 'switchBranch' || flow.busy) return undefined
        let alive = true
        const input = flow.input || {}
        if (!input.branchName) return undefined
        api2('plan', { actionKey: 'switchBranch', input }).then(out => {
          if (!alive || !out || !out.ok) return
          setFlow(f => (f && f.actionKey === 'switchBranch' ? { ...f, plan: out.plan, danger: out.danger } : f))
        })
        return () => { alive = false }
      }, [flow && flow.actionKey === 'switchBranch' ? (flow.input.branchName || '') + '|' + (flow.input.mode || '') : '', api2])

      const treeCtx = { expanded, lazy, revision, t, gitMode, onToggleDir: toggleDir, onReloadDir: loadDir, onOpenFile: openFile, picked: selected, onPick: pickFile }

      const autoCp = !(st.config && st.config.autoCheckpointBeforeAgent === false)
      const pending = activeRequests(st)
      const active = pending.at(-1)
      const saving = pending.some(op => op.label === 'busy.save')
      const preparing = pending.find(op => op.action === 'prepareAction')?.actionKey
      const notice = st.notice?.root === rootKey ? st.notice : null
      const progress = active || notice ? h('div', {
        className: 'gsp-progress' + (!active && notice?.failed ? ' gsp-bad' : ''), role: 'status',
      }, active ? h('span', { className: 'gsp-spinner', 'aria-hidden': true }) : null,
      h('span', null, active ? fmt(t, 'busy.wait', { operation: fmt(t, active.label, active.counts) })
        : notice.preview ? fmt(t, 'busy.previewFailed') : notice.uncertain ? fmt(t, 'busy.network')
        : notice.failed ? [fmt(t, 'result.failed'), notice.saveError ? fmt(t, notice.saveError) : notice.text].filter(Boolean).join(' · ') : fmt(t, notice.key)),
      !active && notice?.preview ? h('button', { type: 'button', className: 'gsp-btn gsp-small',
        onClick: () => startAction(notice.preview.actionKey, notice.preview.input) }, fmt(t, 'busy.retryPreview')) : null,
      !active && notice?.uncertain && !notice.preview ? h('button', { type: 'button', className: 'gsp-btn gsp-small',
        onClick: async () => {
          const out = await refresh()
          if (out?.ok) setResult(prev => missingReceipt(prev) ? null : prev)
        } }, fmt(t, 'busy.check')) : null,
      !active ? h('button', { type: 'button', className: 'gsp-btn gsp-small', 'aria-label': fmt(t, 'busy.close'),
        onClick: () => { st.notice = null; notify(st) } }, h(GspIcon, { name: 'close', size: 14 })) : null) : null
      const toggleAutoCp = async (next) => {
        const root = st.snap?.root
        const out = await api2('config', { autoCheckpointBeforeAgent: next === undefined ? !autoCp : !!next })
        if (out?.ok && out.config && st.snap?.root === root) { st.config = out.config; notify(st) }
      }
      const commitStyle = (st.config && st.config.commitStyle) || 'zh-summary'
      const commitStyleCustom = (st.config && st.config.commitStyleCustom) || ''
      const saveCommitStyle = useCallback(async (patch) => {
        const root = st.snap?.root
        const out = await api2('config', patch)
        if (out?.ok && out.config && st.snap?.root === root) { st.config = out.config; notify(st) }
        return out
      }, [api2, st])

      const head = h(CompactHeader, {
        t, gitMode, snap, menu, onMenu: setMenu, preparing, globalMode: view === 'settings', onMode: switchMode,
        onSettings: () => setView('settings'), onStart: startAction, onAskContext: askContext,
        repoPicker: menu === 'repo' ? h(RepoPicker, { t, api2, compact: true, onDone: out => {
          if (out?.snapshot) applySnapshot(sessionId, out.snapshot, out.version, out.config)
          setView('workspace')
          setDiffPath(null)
          setSelected(new Set())
          if (out?.cwd && out.ok !== false) setResult({ ok: true, result: { ok: true, repo: out.cwd },
            logs: [{ cmd: 'git-save-point repo', code: 0, stdout: fmt(t, 'dir.managing') + ' · ' + out.cwd }] })
          refresh()
        } }) : null,
      })
      const failure = st.snapshotError
      const warning = failure ? h('div', { className: 'gsp-progress gsp-bad gsp-snapshot-error', role: 'alert' },
        h('span', null, fmt(t, snap ? 'snapshot.stale' : 'snapshot.failed'), ' ',
          readErrorText(t, failure)),
        h('button', { type: 'button', className: 'gsp-btn gsp-small', disabled: !!st.retrying,
          onClick: async () => {
            st.retrying = true
            notify(st)
            try { await refreshSnapshot(sessionId, 'manual') }
            finally { st.retrying = false; notify(st) }
          } }, fmt(t, 'common.retry'))) : null
      if (!snap) return h('div', { className: 'gsp-root' }, h(GSPStyles), head,
        warning || h('div', { className: 'gsp-loading' }, fmt(t, 'common.loading')))
      if (!snap.repo) return h('div', { className: 'gsp-root' }, h(GSPStyles), head, warning, progress,
        h('div', { className: 'gsp-body' }, h(NotRepoGuide, { t, api2, refresh,
          apply: out => applySnapshot(sessionId, out?.snapshot, out?.version, out?.config) })))

      const openProposalDiff = (path) => {
        if (!path) return
        setDiffMode('worktree')
        setDiffPath(path)
        setView('diff')
      }

      const agentNoteBar = agentNote && (!agentNote.root || (agentNote.root === rootKey && agentNote.sessionId === sessionId)) &&
        !proposals.some(p => p.requestId && p.requestId === agentNote.requestId)
        ? h('div', { role: 'status', className: 'gsp-agent-note' + (agentNote.ok ? ' gsp-ok' : '') + (agentNote.prompt ? ' gsp-pre' : '') },
          h('div', { className: 'gsp-agent-note-head' },
            h('span', { style: { overflowWrap: 'anywhere' } }, agentNote.text),
            h('button', { type: 'button', className: 'gsp-btn gsp-ghost gsp-small', 'aria-label': fmt(t, 'proposal.close'),
              onClick: () => setAgentNote(null) }, h(GspIcon, { name: 'close', size: 14 }))),
          agentNote.prompt
            ? h('div', { className: 'gsp-agent-prompt-wrap' },
              h('pre', { className: 'gsp-agent-prompt' }, agentNote.prompt),
              h('button', {
                type: 'button', className: 'gsp-btn gsp-small gsp-tone-ai',
                onClick: () => copyPrompt(agentNote.prompt),
              }, fmt(t, 'agent.copy')))
            : null)
        : null

      const commitProposals = proposals.filter(p => p.kind === 'commits')
      const preferredId = task?.requestId || st.lastSaveRequest
      const commitProposal = (preferredId && commitProposals.find(p => p.requestId === preferredId)) ||
        ((!task || task.phase === 'failed') && commitProposals.at(-1)) || null
      const tray = h(AgentProposalTray, {
        t, gitMode, proposals: reviewId ? [...proposals.filter(p => p.id === reviewId), ...proposals.filter(p => p.id !== reviewId)] : proposals,
        onDismiss: dismissProposal,
        onApplyCommits: applyCommits,
        onApplyConflict: applyFromTray,
        onApplyAction: p => SYNC_ACTIONS.has(p.actionKey) || DRAFT_ACTIONS[p.actionKey]
          ? openProposalAction(p) : applyAction({ id: p.id, token: p.plan?.token,
            ...(p.actionKey === 'save' ? { input: confirmedInput(p) } : {}) }),
        onOpenAction: openProposalAction,
        onOpenDiff: openProposalDiff,
        onAppendGitignore: appendGitignore,
        onRefine: refineProposal,
        onExplainProposal: explainProposal,
        commitStyle, commitStyleCustom, onSaveStyle: saveCommitStyle,
      })

      const forceSave = () => {
        if (!safety?.token || safetyBusy) return
        setSafety(null)
        setSafetyError('')
        const approval = { token: safety.token, riskConfirmed: true }
        if (!safety.payload) return runSave(safety.input, approval)
        const apply = safety.payload.groups ? applyCommits : applyAction
        return apply({ ...safety.payload, ...approval })
      }
      const card = flow && !safety ? h(ActionCard, {
        // 换一个操作就换 key，让流光重新播放一次（同一操作 busy 变化不重播）。
        key: String(flow.actionKey || '') + ':' + String(flow.proposalId || ''),
        flow: flow.proposalId && pending.some(op => op.action === 'applyActionProposal') ? { ...flow, busy: true } : flow,
        t, gitMode, snap, api2, onInput: onCardInput, onAgentTask: (kind, extra) => kind === 'nlOrchestrate' ? aiTask(kind, extra) : runAgentTask(kind, extra),
        commitStyle, commitStyleCustom, onSaveStyle: saveCommitStyle,
        onCancel: () => {
          planRequest.current++
          if (DRAFT_ACTIONS[flow.actionKey]) setVaultRefresh(n => n + 1)
          setFlow(null)
        },
        onConfirm: () => flow.proposalId
          ? applyAction({ id: flow.proposalId, input: confirmedInput(flow), token: flow.plan?.token, confirmed: true, previewId: flow.plan?.previewId })
          : flow.actionKey === 'save'
            ? checkSafety(confirmedInput(flow), flow.plan?.token || '')
            : executeAction(flow.actionKey, confirmedInput(flow), flow.afterRemote,
              RESTORE_ACTIONS.has(flow.actionKey) || flow.actionKey === 'stash' ? flow.plan?.scripts : undefined,
              SYNC_ACTIONS.has(flow.actionKey) ? { previewId: flow.plan?.previewId }
                : flow.actionKey === 'rollbackSave' || (flow.actionKey === 'switchBranch' && flow.input?.mode === 'save') ? { token: flow.plan?.token || '' } : undefined),
      }) : null
      const resultCard = result ? h(RunResult, {
        out: result, t, api2,
        onClose: () => setResult(null),
        onRetry: result.result?.applied
          ? result.plan?.input && result.result.code === 'stash-busy' ? () => startAction('stashDrop', result.plan.input) : null
          : result._actionKey && !['stash-apply', 'stash-applied', 'stale-stash', 'stash-incomplete', 'stash-replayed', 'stash-unknown'].includes(result.result?.code) && result.error !== 'stale-stash' &&
            !result.result?.cleanup && !result.result?.writeback && !result.result?.committed && !missingReceipt(result) && !/^apply/.test(result._actionKey) && result._actionKey !== 'restoreRecovery'
          ? () => {
            setResult(null)
            if (result._actionKey === 'stash' || SYNC_ACTIONS.has(result._actionKey) || DRAFT_ACTIONS[result._actionKey] ||
                RESTORE_ACTIONS.has(result._actionKey) || result._actionKey === 'rollbackSave' || result._actionKey === 'save' ||
                (result._actionKey === 'switchBranch' && result._input?.mode === 'save')) return startAction(result._actionKey, result._input || {})
            return executeAction(result._actionKey, result._input || {}, result._afterRemote)
          }
          : null,
      }) : null
      const id = 'gsp-workbench-' + encodeURIComponent(sessionId || 'default')
      const back = () => setView(section)
      const backLabel = fmt(t, 'bench.back', { name: fmt(t, 'bench.' + section) })
      const review = proposal => { setReviewId(proposal?.id || null); setView('proposals') }
      const openStash = () => { setVault('stash'); setView('vault') }
      const conflicts = snap.summary?.conflicts || 0
      const headMode = snap.headState?.mode
      const openConflict = () => {
        const file = snap.entries?.find(e => e.state === 'conflict')
        setShowChangedOnly(true)
        if (file) openFile(file)
        else if (typeof document !== 'undefined') document.getElementById(id + '-files')?.scrollIntoView({ block: 'start' })
      }
      const alerts = view === 'workspace' ? [
        RESCUE_MODE[headMode] ? h(RescueBar, { key: 'rescue', t, gitMode, mode: headMode,
          onBranch: () => startAction('branch', { branchName: 'rescue-' + Date.now().toString(36) }),
          onContinue: () => startAction('continueMidway', { mode: headMode }),
          onAbort: () => startAction('abortMidway', { mode: headMode }), onDiagnose: () => diagnoseRescue(headMode) }) : null,
        conflicts ? h('div', { key: 'conflicts', className: 'gsp-rescue gsp-conflict-alert', role: 'alert' },
          h('strong', null, fmt(t, 'home.conflict.title')),
          h('button', { className: 'gsp-text-btn', type: 'button', onClick: openConflict }, tl(t, gitMode, 'home.conflict.btn', { n: conflicts }))) : null,
      ] : null
      let body
      if (view === 'history') {
        body = h(CommitGraph, { api2, t, gitMode, snap, initialOpenHash: historyHash, refreshKey: snap.timestamp, onStart: startAction,
          onQuickSave, saving, onMutated, onAgentTask: runAgentTask, onAskContext: askContext,
          onGoFiles: () => { setView('workspace'); setDiffPath(null) } })
      } else if (view === 'vault') {
        body = h('div', { className: 'gsp-subpage' },
          h('div', { className: 'gsp-vault-head' },
            h(SegmentedTabs, { items: VAULT_VIEWS, t, label: fmt(t, 'bench.vault'), id: id + '-vault', active: vault, onChange: setVault })),
          h('div', { className: 'gsp-subpage', role: 'tabpanel', id: id + '-vault-panel', 'aria-labelledby': id + '-vault-' + vault },
            vault === 'stash' ? h(StashPanel, { key: scope, api2, t, gitMode, snap, refreshKey: vaultRefresh, onStart: startAction })
              : h(RecoveryPanel, { key: scope, api2, t, gitMode, onMutated, refreshKey: vaultRefresh })))
      } else if (view === 'proposals') {
        body = h('div', { className: 'gsp-subpage gsp-review-page', style: safety?.payload ? { display: 'none' } : undefined },
          h(DetailBar, { title: fmt(t, 'bench.proposals'), onBack: back, backLabel }),
          proposals.length ? tray : h('p', { className: 'gsp-note' }, fmt(t, 'agent.proposalClosed')))
      } else if (view === 'settings') {
        body = h(SettingsPanel, { t, gitMode, autoCp, onToggleAutoCp: toggleAutoCp, backLabel, onBack: back,
          commitStyle, commitStyleCustom, onSaveStyle: saveCommitStyle, onStart: startAction,
          onRefresh: refresh, refreshing: pending.some(op => op.action === 'refresh'), onOpenRepo: () => setMenu('repo') })
      } else if (view === 'diff' && diffPath) {
        body = h(DiffView, {
          key: diffKey, diff, revision, updating: diff && diffResult.revision !== revision,
          path: diffPath, t, gitMode, mode: diffMode, onDiffMode: setDiffMode, canStage: true,
          api2, onMutated: afterConflict, onAgentTask: runAgentTask,
          proposal: proposals.find(p => p.kind === 'conflict' && p.path === diffPath) || null,
          onAskContext: askContext, branch: snap.branch,
          onBack: () => { setView('workspace'); setDiffPath(null) },
        })
      } else {
        body = [
          h(CommandDock, { key: scope, id: id + '-prompts', t, gitMode, snap, api2, draft, onDraft: setDraft, saving, preparing, confirming: !!(flow || safety),
            onQuickSave, onSaveMessage: message => checkSafety({ message }), onStart: startAction, aiAvailable,
            aiUnavailableReason: fmt(t, canSend ? 'agent.noTool' : 'agent.noSession'), task, proposal: commitProposal, proposals,
            onReview: review, onAgentTask: runAgentTask, onAskContext: askContext, onAiTask: aiTask,
            selectedCount: selected.size, onConflict: openConflict, commitStyle, commitStyleCustom, onSaveStyle: saveCommitStyle,
            guard: recoveryId ? h(AgentGuard, { t, recovery: latestAgentRecovery, summary: snap.summary, open: guardId === recoveryId,
              onOpenChange: open => setGuardId(open ? recoveryId : null), onRestore: restoreAgentRecovery,
              onSummarize: () => aiTask('summarizeAgentTurn', {}) }) : h(ProtectionStatus, { t, protection: st.agentProtection }) }),
          h(FilesPanel, { key: 'files', id: id + '-files', t, gitMode, snap, showChangedOnly, onToggleChanged: setShowChangedOnly,
            selected, treeCtx, onStart: startAction, onOpenStash: openStash, onStashUnselected: stashUnselected, latest: snap.head || st.latestCommit, onOpenLatest: hash => setView('history', hash) }),
        ]
      }

      const echoBar = echo && !gitMode ? h('div', { className: 'gsp-echo' },
        h('span', null, fmt(t, 'graph.echo')),
        h('code', { title: echo }, echo),
        h('span', { style: { flex: 1 } }),
        h('button', { className: 'gsp-echo-x', onClick: () => setEcho(null) }, fmt(t, 'graph.echoClose'))) : null

      return h('div', { className: 'gsp-root' }, h(GSPStyles), head,
        h(SegmentedTabs, { items: PRIMARY_VIEWS, active: section, onChange: next => {
          if (view !== next) setView(next)
        }, t, label: fmt(t, 'bench.tabs'), id }),
        warning,
        h('div', { className: 'gsp-pane' + (view === 'workspace' ? ' gsp-workspace' : ''), role: 'tabpanel',
          ref: paneRef, id: id + '-panel', 'aria-labelledby': id + '-' + section, 'data-view': view },
          alerts,
          h(SafetyCard, { t, gitMode, safety, busy: safetyBusy, error: safetyError, onIgnore: safety?.payload ? null : ignoreWarnings, onForce: forceSave,
            onCancel: () => { setSafety(null); setSafetyError('') } }),
          progress, agentNoteBar, card, resultCard, echoBar,
          view !== 'proposals' && view !== 'workspace' && proposals.length ? h('button', {
            className: 'gsp-text-btn', onClick: () => review(),
          }, fmt(t, 'bench.review', { n: proposals.length })) : null,
          body))
    }

    function GitSavePointTitle(props) {
      const t = (props && props.t) || fallbackT
      return h('span', null, fmt(t, 'tab.title'))
    }

    // ── composer dock banner ────────────────────────────────────────────────────
    function PendingBanner(props, ctxRef) {
      // banner 挂在 composer.dock（session 范围）；props 由 inject 工厂供给
      const t = (props && props.t) || fallbackT
      const sessionId = props && props.gspSessionId
      const st = useSavePointStore(sessionId)
      const [width, setWidth] = useState(0)
      const boxRef = useRef(null)
      const snap = st.snap
      const changed = snap?.summary?.changed || 0
      const proposalCount = st.proposals?.length || 0
      const saving = activeRequests(st).some(op => op.label === 'busy.save')
      const notice = st.notice?.root === snap?.root ? st.notice : null
      const saved = notice?.key === 'busy.saved'
      const saveFailed = notice?.failed && notice.label === 'busy.save'
      const visible = !!(snap?.repo && (changed || proposalCount || saving || saved || saveFailed))
      useEffect(() => {
        const el = boxRef.current
        if (!visible || !el) return
        const measure = () => {
          const w = el.getBoundingClientRect().width
          if (w > 0) setWidth(w)
        }
        measure()
        if (typeof ResizeObserver === 'undefined') return
        const ro = new ResizeObserver(measure)
        ro.observe(el)
        return () => ro.disconnect()
      }, [visible])
      if (!visible) return null
      const api2 = makeApi(sessionId)
      const quick = async (e) => {
        if (e && e.stopPropagation) e.stopPropagation()
        if (saving || snap.summary?.conflicts) return
        const check = await checkQuickSave(api2, snap.summary?.saveToken, t)
        if (st.snap?.root !== snap.root) return
        if (!check.ok) {
          st.notice = { root: snap.root, failed: true, label: 'busy.save', text: check.message }
          open()
          return refreshSnapshot(sessionId, 'banner-save-check')
        }
        if (!check.safe) return open(null, null, { ...check, input: {} })
        const out = await api2('execute', { actionKey: 'save', input: {}, confirmed: true, token: check.token })
        if (st.snap?.root !== snap.root) return
        if (out && out.snapshot) applySnapshot(sessionId, out.snapshot, out.version, out.config, st.proposals, st.latestAgentRecovery)
        refreshSnapshot(sessionId, 'banner-quicksave')
        if (!out?.ok || !out.result?.ok) open(null, null, null, { ...out, _actionKey: 'save', _input: {} })
      }
      const open = (e, recoveryId, safety, result) => {
        if (e && e.stopPropagation) e.stopPropagation()
        st.openHome = { root: snap.root, recoveryId, review: !recoveryId && proposalCount > 0, safety, result }
        notify(st)
        const ctx = ctxRef.current
        try { ctx && ctx.sidebarRight && ctx.sidebarRight.openTab(TAB_KIND) } catch { /* host version drift */ }
      }
      const L = bannerLayout(width)
      const full = proposalCount
        ? fmt(t, 'banner.proposals', { n: proposalCount })
        : fmt(t, changed === 1 ? 'banner.pendingOne' : 'banner.pending', { n: changed })
      const status = saving ? fmt(t, 'busy.save') : saved ? fmt(t, 'busy.saved')
        : saveFailed ? fmt(t, notice.uncertain ? 'busy.unknown' : 'busy.saveFailed') : ''
      const summary = L.short ? fmt(t, proposalCount ? 'banner.proposalsShort' : 'banner.pendingShort', { n: proposalCount || changed }) : full
      const stats = !status && !proposalCount && snap.stats
      const added = '+' + (snap.stats?.adds || 0)
      const deleted = '−' + (snap.stats?.dels || 0)
      const quickLabel = fmt(t, 'graph.quickSave')
      const expandLabel = fmt(t, 'banner.view')
      const recovery = st.latestAgentRecovery
      return h('div', {
        className: 'gsp-banner', 'data-tier': L.tier, ref: boxRef, onClick: open,
        role: 'group', 'aria-label': fmt(t, 'tab.title'),
      },
        h(GSPStyles),
        h('span', { className: 'gsp-banner-dot' + (saveFailed ? ' gsp-bad' : ''), 'aria-hidden': true }),
        h('span', { className: 'gsp-banner-title', role: 'status', title: stats ? full + ' · ' + added + ' ' + deleted : status || full },
          !status && proposalCount > 0 ? h(GspIcon, { name: 'sparkles', size: 12 }) : null,
          status || summary,
          stats && !L.short ? h('span', null, ' · ',
            h('span', { className: 'gsp-hero-add' }, added), ' ',
            h('span', { className: 'gsp-hero-del' }, deleted)) : null),
        h('span', { className: 'gsp-banner-acts' },
          L.shield && changed > 0 && recovery ? h('button', {
            className: 'gsp-banner-btn', type: 'button', disabled: saving,
            onClick: e => open(e, recovery.id),
          }, fmt(t, 'banner.undo')) : null,
          changed > 0 && !proposalCount && !(saveFailed && notice.uncertain) ? h('button', {
            className: 'gsp-banner-btn gsp-primary', type: 'button', disabled: saving || !!snap.summary.conflicts, 'aria-busy': saving,
            onClick: quick, title: saveScope(t, snap.summary || {}), 'aria-label': quickLabel,
          }, L.quickLabel ? quickLabel : h(GspIcon, { name: 'save', size: 14 })) : null,
          h('button', {
            className: 'gsp-banner-btn', type: 'button', onClick: open, title: expandLabel, 'aria-label': expandLabel,
          }, L.quickLabel ? expandLabel : h(GspIcon, { name: 'chevron', size: 14 }))))
    }

    // ── module wiring (AGY MCP App adapter) ──────────────────────────────────
    let fallbackT = key => key
    const ctxRef = {
      current: {
        sessions: {
          binding: () => ({
            session: typeof getSession === 'function' ? getSession() : null,
          }),
        },
      },
    }

    function createTranslator(lang) {
      const code = String(lang || '').toLowerCase().startsWith('en') ? 'en' : 'zh'
      const dict = DICTS[code] || DICTS.zh
      const T = (key, params) => {
        const raw = Object.prototype.hasOwnProperty.call(dict, key)
          ? dict[key]
          : (Object.prototype.hasOwnProperty.call(DICTS.zh, key) ? DICTS.zh[key] : key)
        if (!params || typeof raw !== 'string') return raw
        return raw.replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? String(params[k]) : `{${k}}`))
      }
      fallbackT = T
      return T
    }

    return {
      GitSavePointPanel,
      GitSavePointTitle,
      createTranslator,
      refreshSnapshot,
      storeFor,
      __test: {
        DICTS, fmt, tl, buildSubTree, pruneChanged, normalizeNewFileDiff,
        MODE_STORAGE_KEY, normalizeMode, readModePreference, saveModePreference, resolveMode, pickMode, resetPageMode,
        laneColor, lanePath, heatScale, unwrapGraphPayload, reachableCommits, collapseRuns, visibleLayout,
        CONFLICT_LINE_RE, isConflictLine, DiffLines,
        GSP_CSS, GSP_GRAPH_CSS, GSP_P3_CSS, GSP_MAP_CSS, GSP_HUB_CSS, GSPStyles,
        ROW_H, LANE_W, LANE_COLORS, bannerLayout, GspIcon,
        Shield, SaveCard, HeatStrip, CommitGraph, graphKnob, SaveDrawer, ComparePanel, DiffView, RepoPicker, NotRepoGuide, SAVE_CATS,
        undoErrorText,
        CompactHeader, BranchPopover, SegmentedTabs, CommandDock, dockRoute, dockCommand, FilesPanel, SettingsPanel, GitSavePointPanel,
        StashIntroAnim, StashGuide, StashComposer, StashDrafts, StashPanel, stashChangedEntries, stashPicked, stashInputFor,
        COMMIT_STYLE_LIST, CommitStylePicker, CommitStyleQuickBar, ActionCard, SafetyCard,
        AgentProposalTray, CommitProposalCard, AgentGuard, triggerAgentTask, PendingBanner,
        stores, API_PATH, api, storeFor, makeApi, applySnapshot, refreshSnapshot, watchLoop, sleep,
        DiagnoseButton, focusErrorLines,
        ConfigFix, RemoteGuide, runDiagnosis, deliverPrompt, buildDiagnosePrompt, copyText, needRemoteFlow,
      },
    }
}
