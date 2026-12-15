'use strict'
// ─────────────────────────────────────────────────────────────────────────────
// Git Save Point · 变更监听层 (watcher.cjs)
//
// 信号中枢：把三类来源（fs/会话工具/轮询）的变更通知合并、尾随防抖后统一发出
// 一个 { sources, seq, at } 事件。UI/host 只需订阅一个流。
//
// 为什么自己写而不直接用 setInterval：宿主环境（DSH host timer 服务）与
// 测试（fakeClock）都需要可注入的调度器；schedule/unschedule 两个函数即全部
// 依赖，随时可换宿主实现。
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_SCHEDULE = (fn, ms) => setTimeout(fn, ms)
const DEFAULT_UNSCHEDULE = id => clearTimeout(id)

/**
 * @param {object} opts
 * @param {number} opts.debounceMs  尾随防抖窗口（默认 300ms）
 * @param {number} [opts.pollMs]    兜底轮询间隔；不传则不开轮询
 * @param {(fn, ms) => id} opts.schedule
 * @param {(id) => void} opts.unschedule
 */
function createChangeHub(opts = {}) {
  const debounceMs = opts.debounceMs != null ? opts.debounceMs : 300
  const pollMs = opts.pollMs || 0
  const schedule = opts.schedule || DEFAULT_SCHEDULE
  const unschedule = opts.unschedule || DEFAULT_UNSCHEDULE

  const subscribers = new Set()
  const pendingSources = new Set()
  let debounceId = null
  let pollId = null
  let seq = 0

  function flush() {
    debounceId = null
    if (pendingSources.size === 0) return
    const sources = [...pendingSources]
    pendingSources.clear()
    seq += 1
    const event = { sources, seq, at: Date.now() }
    for (const fn of subscribers) {
      try { fn(event) } catch { /* 订阅方异常不阻断其他订阅方 */ }
    }
  }

  /** 记录一个变更信号号（'fs' | 'session' | 'tools' | 'poll' | …）。*/
  function notify(source) {
    pendingSources.add(source)
    if (debounceId != null) unschedule(debounceId)
    debounceId = schedule(flush, debounceMs) // 尾随式：新信号推迟刷新
  }

  /** 立即触发一次刷新（把防抖窗口内的信号一并发出）。*/
  function flushNow() {
    if (debounceId != null) { unschedule(debounceId); debounceId = null }
    flush()
  }

  /** 订阅刷新事件，返回退订函数。*/
  function subscribe(fn) {
    subscribers.add(fn)
    return () => subscribers.delete(fn)
  }

  function pollTick() {
    pollId = null
    notify('poll')
    if (pollMs) pollId = schedule(pollTick, pollMs)
  }

  /** 启动兜底轮询（fs/会话信号都失灵时的最后防线）。*/
  function startPolling() {
    if (!pollMs || pollId != null) return
    pollId = schedule(pollTick, pollMs)
  }

  function stopPolling() {
    if (pollId != null) { unschedule(pollId); pollId = null }
  }

  /** 清理全部定时器与订阅（插件停用/切换会话时调用）。*/
  function dispose() {
    stopPolling()
    if (debounceId != null) { unschedule(debounceId); debounceId = null }
    pendingSources.clear()
    subscribers.clear()
  }

  return { notify, flushNow, subscribe, startPolling, stopPolling, dispose }
}

module.exports = { createChangeHub }
