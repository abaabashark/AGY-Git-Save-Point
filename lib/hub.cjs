'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// Git Save Point · 版本中枢 (hub.cjs)
//
// 一个工作区一个 hub：把"有人动过文件"这件事压缩成一个单调递增的版本号。
//
//   · touch(source)  记一笔信号，尾随防抖后才 +1（避免一次保存触发十次刷新）
//   · bump(reason)   立即 +1（Agent 轮次结束、用户点了按钮时用）
//   · wait(since)    长轮询：等到 version > since 就返回，最多等 timeoutMs
//
// 这样前端不需要 8 秒死轮询：平时挂一个 wait，有变化立刻回来。
// schedule/unschedule 可注入，测试里用假时钟即可精确验证防抖与超时。
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_SCHEDULE = (fn, ms) => setTimeout(fn, ms)
const DEFAULT_UNSCHEDULE = id => clearTimeout(id)

const DEFAULT_DEBOUNCE_MS = 250
const DEFAULT_WAIT_MS = 20000
const MAX_WAIT_MS = 60000

/**
 * @param {object} opts
 * @param {number} [opts.debounceMs] 尾随防抖窗口
 * @param {(fn, ms) => any} [opts.schedule]
 * @param {(id) => void} [opts.unschedule]
 * @param {() => number} [opts.now]
 * @param {(payload: {version: number, reason: string, sources: string[]}) => void} [opts.onBump]
 */
function createVersionHub(opts = {}) {
  const debounceMs = opts.debounceMs != null ? opts.debounceMs : DEFAULT_DEBOUNCE_MS
  const schedule = opts.schedule || DEFAULT_SCHEDULE
  const unschedule = opts.unschedule || DEFAULT_UNSCHEDULE
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const onBump = typeof opts.onBump === 'function' ? opts.onBump : null

  let version = 0
  let timer = null
  let disposed = false
  const pending = new Set()
  const waiters = new Set()
  const history = []

  function settle(w) {
    if (w.timer != null) {
      unschedule(w.timer)
      w.timer = null
    }
    waiters.delete(w)
  }

  function resolveWaiters() {
    for (const w of [...waiters]) {
      if (version > w.since) {
        settle(w)
        w.resolve({ ok: true, version, changed: true, reason: lastReason, waited: now() - w.startedAt })
      }
    }
  }

  let lastReason = 'init'

  function doBump(reason, sources) {
    timer = null
    if (disposed) return version
    version += 1
    lastReason = reason || 'change'
    const payload = { version, reason: lastReason, sources: sources || [] }
    history.push({ ...payload, at: now() })
    if (history.length > 50) history.shift()
    resolveWaiters()
    if (onBump) {
      try {
        onBump(payload)
      } catch {
        /* 观察者异常不影响版本推进 */
      }
    }
    return version
  }

  function scheduleFlush() {
    if (disposed) return
    if (timer != null) unschedule(timer)
    timer = schedule(() => {
      const sources = [...pending]
      pending.clear()
      doBump(sources.length > 1 ? 'many' : sources[0] || 'change', sources)
    }, debounceMs)
  }

  /** 记一笔变更信号（防抖合并）。 */
  function touch(source = 'fs') {
    if (disposed) return version
    pending.add(String(source || 'fs'))
    scheduleFlush()
    return version
  }

  /** 立即 +1（绕过防抖）。 */
  function bump(reason = 'manual') {
    if (disposed) return version
    if (timer != null) {
      unschedule(timer)
      timer = null
    }
    pending.clear()
    return doBump(reason, [reason])
  }

  /** 立即把防抖窗口里的信号发出去。 */
  function flush() {
    if (disposed) return version
    if (timer != null) {
      unschedule(timer)
      timer = null
    }
    if (pending.size === 0) return version
    const sources = [...pending]
    pending.clear()
    return doBump(sources.length > 1 ? 'many' : sources[0], sources)
  }

  /**
   * 长轮询：等到版本号大于 `since`。
   * 版本号没变就挂起，超时返回 changed:false（前端据此重挂，绝不死循环）。
   */
  function wait(since, timeoutMs) {
    const from = Number.isFinite(Number(since)) ? Number(since) : 0
    if (disposed) return Promise.resolve({ ok: true, version, changed: false, reason: 'disposed', waited: 0 })
    if (version > from) {
      return Promise.resolve({ ok: true, version, changed: true, reason: lastReason, waited: 0 })
    }
    const budget = Math.min(
      MAX_WAIT_MS,
      Math.max(0, Number.isFinite(Number(timeoutMs)) ? Number(timeoutMs) : DEFAULT_WAIT_MS),
    )
    return new Promise(resolve => {
      const w = { since: from, resolve, timer: null, startedAt: now() }
      waiters.add(w)
      w.timer = schedule(() => {
        w.timer = null
        waiters.delete(w)
        resolve({ ok: true, version, changed: version > from, reason: 'timeout', waited: now() - w.startedAt })
      }, budget)
    })
  }

  function state() {
    return { version, reason: lastReason, waiters: waiters.size, pending: [...pending], disposed }
  }

  function dispose() {
    disposed = true
    if (timer != null) {
      unschedule(timer)
      timer = null
    }
    for (const w of [...waiters]) {
      settle(w)
      w.resolve({ ok: true, version, changed: false, reason: 'disposed', waited: now() - w.startedAt })
    }
    pending.clear()
    history.length = 0
  }

  return { version: () => version, state, touch, bump, flush, wait, dispose, history: () => [...history] }
}

module.exports = { createVersionHub, DEFAULT_DEBOUNCE_MS, DEFAULT_WAIT_MS, MAX_WAIT_MS }
