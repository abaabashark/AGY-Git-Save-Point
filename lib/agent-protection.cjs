'use strict'

const { makeRecovery, loadRecoveries } = require('./intent.cjs')
const { resolveCommit } = require('./write-guard.cjs')

const TTL = 24 * 60 * 60 * 1000
const FALLBACK_COOLDOWN = 20000

function sessionIds(event) {
  return [...new Set([event?.agent?.id, event?.agent?.session?.id, event?.sessionId, event?.session?.id]
    .filter(id => typeof id === 'string' && id))]
}

// ToolExecution 通常只有 agent，轮次来自同一会话的 agent/pre-step。
// 绑定仅在当前宿主内有效。重载后保留保险箱，不从同 HEAD 的历史记录猜测起点。
function createAgentProtection(entryForSession, configFor) {
  const turns = new Map()

  function step(event) {
    const [id = '', other] = sessionIds(event)
    if (other) return
    const number = event?.turnId ?? event?.turn
    const previous = turns.get(id)
    if (!previous || previous.number !== number || previous.stopped) {
      turns.set(id, { number })
      previous?.entry?.hub.touch('agent')
    }
  }

  function stop(event) {
    const [id = '', other] = sessionIds(event)
    const turn = turns.get(id)
    if (turn && !other) turn.stopped = true
  }

  async function capture(entry, turn) {
    try {
      if (!(await configFor(entry.executor)).autoCheckpointBeforeAgent) {
        turn.status = 'disabled'
        return
      }
      const result = await makeRecovery(entry.executor, {
        label: 'AI 改码前自动保护点', source: 'agent', keepClean: true,
      })
      if (!result.recovery) throw new Error(result.reason || 'checkpoint-failed')
      turn.point = result.recovery
      turn.status = 'protected'
    } catch (err) {
      turn.status = 'failed'
      turn.reason = err.message
    } finally {
      entry.hub.bump('checkpoint')
    }
  }

  async function beforeWrite(event) {
    const ids = sessionIds(event)
    if (ids.length > 1) {
      for (const id of ids) {
        const entry = entryForSession(id)
        turns.set(id, { entry, status: 'uncertain' })
        entry.lastAgentWrite = null
        entry.hub.bump('checkpoint')
      }
      return
    }
    const id = ids[0] || ''
    const entry = entryForSession(id)
    const number = event.turnId ?? event.turn
    let turn = turns.get(id)
    if (!turn || turn.stopped || turn.explicit || (turn.entry && turn.entry !== entry) ||
        (number != null && turn.number !== number)) {
      turn = { number }
      turns.set(id, turn)
    }
    if (turn.entry) {
      if (entry.lastAgentWrite !== turn) {
        // 两个会话交替写同一工作树，任何一个起点都不能只撤回自己的修改。
        entry.lastAgentWrite = null
        entry.hub.bump('checkpoint')
      }
      // 同轮并行工具都要等第一份备份写完。失败后也不能把中间版本当成起点。
      if (turn.number != null) return turn.pending
      // 老宿主没有轮次和结束事件，保留拍点节流，但不能承诺是同一轮。
      turn.uncertain = true
      if (Date.now() - turn.started < FALLBACK_COOLDOWN) {
        entry.hub.bump('checkpoint')
        return turn.pending
      }
    }
    turn.entry = entry
    turn.started = Date.now()
    entry.lastAgentWrite = turn
    turn.pending = capture(entry, turn)
    await turn.pending
  }

  // 主动拍点仍进保险箱，但不得替换本轮写入前已经确定的起点或掩盖失败。
  function explicit(entry, id, point) {
    const current = turns.get(id)
    if (current && !current.stopped && !current.explicit) return
    const turn = { entry, point, explicit: true, status: 'protected' }
    turns.set(id, turn)
    entry.lastAgentWrite = turn
  }

  async function state(entry, id, snapshot) {
    const turn = turns.get(id)
    if (!turn || turn.entry !== entry || turn.consumed) return { latestAgentRecovery: null }
    const unavailable = status => ({ latestAgentRecovery: null, agentProtection: { status, reason: turn.reason } })
    if (turn.status !== 'protected') return unavailable(turn.status || 'pending')
    const point = turn.point
    // pre-execute 后工具可能尚未真正写入，不能把那次干净的刷新当作用户已放弃改动。
    if (snapshot.summary?.changed > 0) turn.sawChanges = true
    if (snapshot.summary?.changed === 0 && (turn.stopped || turn.sawChanges)) {
      turn.consumed = true
      return { latestAgentRecovery: null }
    }
    if (turn.uncertain || entry.lastAgentWrite !== turn || !snapshot.repo || snapshot.branch !== point.branch ||
        (snapshot.head?.hash ?? null) !== point.head || snapshot.summary?.conflicts ||
        !['attached', 'detached'].includes(snapshot.headState?.mode)) return unavailable('uncertain')
    try {
      const list = await loadRecoveries(entry.executor)
      const item = list.find(r => r.id === point.id)
      const age = Date.now() - Number(item?.createdAt)
      if (!Number.isFinite(age) || age < -300000 || age > TTL ||
          item.commit !== point.commit || item.ref !== point.ref || item.indexTree !== point.indexTree || item.head !== point.head ||
          item.format !== point.format || item.rawTree !== point.rawTree || item.tree !== point.tree ||
          await resolveCommit(entry.executor, point.ref) !== point.commit ||
          turn.consumed || turns.get(id) !== turn || entry.lastAgentWrite !== turn) return unavailable('uncertain')
      return { latestAgentRecovery: item, agentProtection: { status: 'protected' } }
    } catch {
      return unavailable('uncertain')
    }
  }

  function restored(entry) {
    if (entry.lastAgentWrite) entry.lastAgentWrite.consumed = true
    entry.lastAgentWrite = null
  }

  return { step, stop, beforeWrite, explicit, state, restored }
}

module.exports = { createAgentProtection, sessionIds }
