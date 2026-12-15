'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// Git Save Point · Layer 1 —— Git 核心执行层 (git-exec.cjs)
//
// 职责（且仅职责）：
//   1. 所有 git 调用的唯一出口：安全子进程、参数数组（不经 shell，天然免疫注入
//      与中文/空格路径转义问题）。LC_ALL=C 固定英文报错、core.quotepath=false
//      保证路径原样输出。
//   2. 把生硬的 git stderr 翻译成新手可读的 { plain, hint, commands }。
//   3. run()（失败抛 GitError）与 runSafe()（失败不抛）两种语义。
//
// 不做：状态解析（git-model）、防抖（watcher）、业务编排（repository）。
// ─────────────────────────────────────────────────────────────────────────────

const { spawn: cpSpawn } = require('child_process')

/** 默认子进程适配器：argv[0]=可执行文件。与 host 侧 subprocess 服务对接时
 *  只需提供一个同签名适配器（见 index.js），本文件零改动。*/
function defaultSpawn(argv, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = cpSpawn(argv[0], argv.slice(1), {
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env || {}) },
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let killed = false
    const cap = opts.maxChars || 32 * 1024 * 1024
    // 让流保留跨 Buffer 的 UTF-8 字节，避免把一个路径解码成另一个名字。
    // cat-file --batch 输出中夹有任意二进制内容，按原始块交给调用方。
    if (!opts.onStdout) child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    let streamError
    function abort(err) {
      streamError ||= err
      child.kill()
    }
    if (opts.input !== undefined) {
      child.stdin.on('error', abort)
      // update-ref --stdin 接到 prepare 回执后，调用方才会发送 commit 或 abort。
      if (opts.input instanceof require('node:stream').Readable) opts.input.pipe(child.stdin)
      else child.stdin.end(opts.input)
    }
    child.stdout.on('data', d => {
      if (streamError) return
      if (opts.onStdout) {
        try { opts.onStdout(d) } catch (err) { abort(err) }
      } else {
        stdout += d
        if (stdout.length > cap) { killed = true; child.kill() }
      }
    })
    child.stderr.on('data', d => { stderr += d; if (stderr.length > cap) { killed = true; child.kill() } })
    child.on('error', reject)
    child.on('close', code => {
      if (streamError) { reject(streamError); return }
      if (killed) { reject(new Error('git-save-point: subprocess output exceeded cap')); return }
      resolve({ code: code === null ? 1 : code, stdout, stderr })
    })
  })
}

// ── 报错翻译表 ─────────────────────────────────────────────────────────────────
// 顺序敏感：先具体后宽泛。raw 为 git stderr（LC_ALL=C 下为英文）。
const GIT_ERROR_RULES = [
  {
    kind: 'not-a-repo',
    match: raw => /not a git repository/i.test(raw),
    plain: '当前目录还不是一个 Git 仓库（也没找到上层仓库）。',
    hint: '版本保护尚未开启：可以让 Git Save Point 一键初始化仓库。',
    commands: [],
  },
  {
    kind: 'auth-failed',
    match: raw => /Authentication failed for/i.test(raw),
    plain: '远程仓库拒绝了这次上传：账号认证失败（用户名或密码/令牌不对）。',
    hint: '常见于 HTTPS 方式 + 密码已废弃（GitHub 现在要求令牌）。请改用个人访问令牌或 SSH。',
    commands: [
      'git config --global credential.helper manager   # Windows 凭据管理器（推荐）',
      'git config --global credential.helper store      # macOS/Linux 简单存储',
      '# GitHub 已停用密码登录：请在仓库 Settings→Developer settings 生成 Token，粘贴为密码',
    ],
  },
  {
    kind: 'auth-missing',
    match: raw => /could not read Username|terminal prompts disabled/i.test(raw),
    plain: '缺少远程仓库的登录凭据，且插件内无法弹出终端输入框。',
    hint: '请先在终端里手动执行一次需要登录的 git 命令完成认证，或配置凭据助手后重试。',
    commands: [
      'git config --global credential.helper manager   # 配置后自动记住凭据',
      'git pull                                        # 在终端中完成一次交互登录',
    ],
  },
  {
    kind: 'ssh-key',
    match: raw => /Permission denied \(publickey\)/i.test(raw),
    plain: '远程仓库拒绝了连接：SSH 公钥未配置或未添加到你的账号。',
    hint: '需要生成 SSH 密钥并把公钥粘贴到 GitHub/GitLab 账号的 SSH Keys 设置里。',
    commands: [
      'ssh -T git@github.com    # 测试 SSH 连通性',
      'ssh-add                  # 把密钥加入本会话',
      'cat ~/.ssh/id_ed25519.pub  # 复制公钥内容，粘贴到平台账号设置',
    ],
  },
  {
    kind: 'locked',
    match: raw => /Another git process|index\.lock/i.test(raw),
    plain: '另一个 Git 进程似乎正在操作这个仓库（或上次异常退出留下了锁文件）。',
    hint: '确认没有别的窗口在跑 git 后，可删除锁文件重试。',
    commands: ['Remove-Item .git/index.lock        # PowerShell（确认无其他 git 进程后执行）'],
  },
  {
    kind: 'behind-remote',
    match: raw => /Updates were rejected because the tip|non-fast-forward|failed to push some refs/i.test(raw),
    plain: '上传被拒绝：远程仓库上有你本地没有的新提交（两边各自前进过了）。',
    hint: '先把远程的更新拉下来（合并好再上传），这是正常流程不是出错。',
    commands: [
      'git pull --rebase   # 先拉取远程更新',
      'git push            # 再上传',
    ],
  },
  {
    kind: 'no-upstream',
    // push 报 no upstream / has no upstream branch；pull 报 tracking information（两个分支还没建立关联）
    match: raw => /no upstream configured for branch|There is no tracking information for the current branch|The current branch \S+ has no upstream branch/i.test(raw),
    plain: '当前分支还没有和云端分支建立关联，Git 不知道该上传到哪里。',
    hint: '用 --set-upstream 建立关联并首次推送（远程分支不存在会自动创建）。',
    commands: ['git push --set-upstream origin <分支名>   # 首次推送当前分支'],
    needsConfig: { kind: 'upstream', fields: [] },
  },
  {
    kind: 'identity-missing',
    match: raw => /Author identity unknown|unable to auto-detect email address|Committer identity unknown|empty ident name|Please tell me who you are/i.test(raw),
    plain: '还没告诉 Git "你是谁"，所以无法创建存档（提交）。',
    hint: '填一次名字和邮箱即可（只是写进存档记录，不会发给任何人）；Git Save Point 下方可直接填好并重试。',
    commands: [
      'git config user.name "你的名字"',
      'git config user.email "you@example.com"',
    ],
    needsConfig: { fields: ['user.name', 'user.email'] },
  },
  {
    kind: 'filename-too-long',
    match: raw => /Filename too long/i.test(raw),
    plain: '有文件的完整路径超过了 Windows 默认 260 字符上限，导致 Git 暂存失败。',
    hint: 'Git Save Point 已自动开启单次长路径兼容；如在终端里仍遇到，可开启 core.longpaths 或把临时大目录加入 .gitignore。',
    commands: [
      'git config core.longpaths true   # 允许当前仓库处理超长路径',
    ],
  },
  {
    kind: 'embedded-repo',
    match: raw => /does not have a commit checked out|adding embedded git repository/i.test(raw),
    plain: '当前目录里包含了一个还没存档过的嵌套子仓库，导致整目录暂存失败。',
    hint: '如果你本来就想管理那个子项目，请点顶部「更换代码仓」切进子目录；如果这是总仓库，请把子仓库目录加入 .gitignore 或先在子仓库内完成一次提交。',
    commands: [],
  },
  {
    kind: 'nothing-to-commit',
    match: raw => /nothing to commit|no changes added to commit|nothing added to commit/i.test(raw),
    plain: '当前没有可以写入本次存档的改动。',
    hint: '工作区已经是干净的，或者改动只发生在嵌套子仓库内部；若要存档子仓库请切到对应代码仓。',
    commands: [],
  },
  {
    kind: 'unmerged-files',
    match: raw => /Committing is not possible because you have unmerged files|you have unmerged paths|Exiting because of an unresolved conflict/i.test(raw),
    plain: '还有未解决的合并冲突文件，暂时不能存档。',
    hint: '请先点开带「冲突」标记的文件完成选择，再点「保存当前进度」。',
    commands: [],
  },
  {
    kind: 'dubious-ownership',
    match: raw => /detected dubious ownership in repository/i.test(raw),
    plain: 'Git 拒绝操作这个目录：当前系统账号与目录所有者不一致（安全限制）。',
    hint: '在终端把该目录加入 Git 信任白名单即可恢复。',
    commands: [
      'git config --global --add safe.directory "*"   # 或把 * 换成具体仓库路径',
    ],
  },
  {
    kind: 'gpg-failed',
    match: raw => /gpg failed to sign the data|failed to write commit object/i.test(raw),
    plain: '提交签名（GPG/SSH）失败，插件里无法弹出密钥密码框。',
    hint: '可在当前仓库临时关闭自动签名，或先在终端完成一次解锁后重试。',
    commands: [
      'git config commit.gpgsign false   # 仅当前仓库关闭提交签名',
    ],
  },
  {
    kind: 'no-push-destination',
    match: raw => /No configured push destination|No remote repository specified/i.test(raw),
    plain: '这个仓库还没绑定远程地点，Git 不知道要上传到哪里。',
    hint: '先添加上传地址（remote），再点上传；如果本来只想本地存档，可以忽略这一步。',
    commands: [
      'git remote add origin <仓库地址>   # 例如 https://github.com/你/项目.git',
      'git push -u origin <分支名>        # 首次上传并建立关联',
    ],
  },
  {
    kind: 'no-commits',
    match: raw => /does not have any commits yet/i.test(raw),
    plain: '仓库里还没有任何提交，这个操作需要至少存在一次"存档"。',
    hint: '先把当前进度存档（提交一次），再继续后续操作。',
    commands: [],
  },
  {
    kind: 'conflict',
    match: raw => /Automatic merge failed|CONFLICT /i.test(raw),
    plain: '合并/拉取时发现了两边改动同一处导致的冲突。',
    hint: 'Git Save Point 会标出冲突文件；解决后即可继续（插件提供白话引导）。',
    commands: [],
  },
  {
    kind: 'permission-denied',
    match: raw => /unable to index file|insufficient permission|Permission denied/i.test(raw),
    plain: '有文件被其他程序占用或当前账号缺少读写权限，Git 暂时无法写入。',
    hint: '请关闭正在占用该文件的编辑器/程序后重试，或检查下方报错中的具体文件路径。',
    commands: [],
  },
  {
    // 远端地址存在也可能无法访问。优先保留上面的认证、权限和配置错误。
    kind: 'remote-unavailable',
    match: raw => /does not appear to be a git repository|Could not read from remote repository|fatal: unable to access |Could not resolve host(?:name)?\b/i.test(raw),
    plain: '暂时无法访问远程仓库，同步已停止。',
    hint: '请检查网络连接、远程仓库地址和访问权限。恢复访问后，点「重试」重新预览并确认。',
    commands: [],
  },
  {
    kind: 'bad-args',
    match: (raw, code) => code === 129 || /unknown switch|usage: git /i.test(raw),
    plain: '这条 Git 命令的参数写法不被识别（可能拼写或顺序有误）。',
    hint: '可运行 git <子命令> --help 查看正确格式；插件命令模式下可直接修改参数重试。',
    commands: [],
  },
]

/** 纯函数：把 git stderr 翻译为白话。永远返回对象，绝不抛出。*/
function translateGitError(raw, meta = {}) {
  const text = String(raw == null ? '' : raw).trim()
  for (const rule of GIT_ERROR_RULES) {
    if (rule.match(text, meta.code)) {
      return {
        kind: rule.kind, plain: rule.plain, hint: rule.hint, commands: rule.commands.slice(),
        ...(rule.needsConfig ? { needsConfig: rule.needsConfig } : {}),
      }
    }
  }
  return {
    kind: 'unknown',
    plain: 'Git 返回了一个未识别的错误（原始信息已保留在下方）。',
    hint: '可把原始报错复制给 AI 助手，请它帮忙诊断。',
    commands: [],
    raw: text,
  }
}

/** 统一错误类型：带白话翻译与结构化字段。*/
class GitError extends Error {
  constructor(fields) {
    super(fields.plain ? `${fields.plain}（原始信息：${fields.raw || ''}）` : fields.raw || 'git failed')
    this.name = 'GitError'
    this.kind = fields.kind
    this.plain = fields.plain
    this.hint = fields.hint
    this.commands = fields.commands || []
    this.needsConfig = fields.needsConfig || null
    this.raw = fields.raw || ''
    this.code = fields.code
    this.args = fields.args || []
  }
}

/** 执行器工厂：spawn 可注入（测试/宿主服务适配），cwd 为默认工作目录。*/
function createGitExecutor({ spawn = defaultSpawn, cwd = process.cwd(), env } = {}) {
  const BASE_ENV = { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', ...(env || {}) }

  async function execGit(args, opts = {}) {
    // core.quotepath=false：路径不做八进制转义，中文/空格原样保留。
    // core.longpaths=true：Windows 下路径超 260 字符时不再报 Filename too long。
    const argv = ['git', '-c', 'core.quotepath=false', '-c', 'core.longpaths=true', ...args]
    // opts.env 叠加在 BASE_ENV 之上：恢复点快照用临时 GIT_INDEX_FILE，绝不碰用户暂存区。
    return spawn(argv, {
      cwd: opts.cwd || cwd, env: { ...BASE_ENV, ...(opts.env || {}) },
      input: opts.input, onStdout: opts.onStdout,
    })
  }

  /** 失败抛 GitError。成功返回 { code, stdout, stderr }（code 恒 0）。
   *  注意：不少 git 命令（如 stash apply 的冲突提示）把报错打到 stdout，
   *  所以错误原文要合并 stderr+stdout，否则用户看到空白的"未识别错误"。*/
  async function run(args, opts = {}) {
    const res = await execGit(args, opts)
    if (res.code === 0) return res
    const combined = [res.stderr.trim(), res.stdout.trim()].filter(Boolean).join('\n')
    const t = translateGitError(combined, { code: res.code })
    throw new GitError({
      kind: t.kind,
      plain: t.plain,
      hint: t.hint,
      commands: t.commands,
      needsConfig: t.needsConfig || null,
      raw: t.raw !== undefined ? t.raw : combined,
      code: res.code,
      args,
    })
  }

  /** 失败不抛：返回 { ok:true, code, stdout, stderr } 或 { ok:false, error: GitError }。*/
  async function runSafe(args, opts = {}) {
    try {
      const res = await run(args, opts)
      return { ok: true, code: res.code, stdout: res.stdout, stderr: res.stderr }
    } catch (err) {
      if (err instanceof GitError) return { ok: false, error: err }
      // 子进程本身失败（ENOENT 等）——包装为统一形态。
      return {
        ok: false,
        error: new GitError({
          kind: 'spawn-failed',
          plain: '无法启动 git 程序（可能未安装或不在 PATH 中）。',
          hint: '请安装 Git for Windows / git 并重试。',
          commands: [],
          raw: String(err && err.message || err),
          code: -1,
          args,
        }),
      }
    }
  }

  /** 版本探测：{ raw, major, minor }；失败抛 GitError。*/
  async function version(opts = {}) {
    const res = await run(['--version'], opts)
    const m = /git version (\d+)\.(\d+)/.exec(res.stdout)
    return {
      raw: res.stdout.trim(),
      major: m ? Number(m[1]) : 0,
      minor: m ? Number(m[2]) : 0,
    }
  }

  return { run, runSafe, version, cwd }
}

module.exports = { createGitExecutor, translateGitError, GitError, defaultSpawn }
