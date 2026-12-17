/**
 * Runtime controller: parks new turns at the `agent/pre-step` waterfall while
 * the schedule says "peak", lets in-flight turns finish, and releases parked
 * turns automatically as soon as the schedule flips to off-peak.
 *
 * ── Why `agent/pre-step` (turn step 1 only) ────────────────────────────────
 * The loop calls the `agent/pre-step` waterfall after claiming the inbox
 * messages for a step and before appending `step/start` / `user/message` or
 * issuing a model request. Parking a step-1 call therefore:
 *   - pauses "new turns / new messages" before any model call is made;
 *   - never interrupts a turn that is already running: later steps of the same
 *     turn use step > 1 and are passed straight through (tool calls finish);
 *   - resumes automatically when the held promise resolves — the loop then
 *     continues the very same step with no user confirmation.
 *
 * Sub-agents: only step 1 is gated, and a sub-agent whose root turn was
 * already in flight when peak began is exempt (the `grace` set) so the
 * in-flight parent turn can still complete its tool calls. Background jobs
 * are local processes and are not killed: any turn their completion notice
 * wakes up is a new turn and is parked like any other. Scheduled reminders
 * that fire during peak start a new turn and are parked the same way.
 *
 * Everything is dependency-injected so the state machine can be unit tested
 * with a fake clock and fake agents.
 */

import { isDeepSeekSelection, renderTemplate } from './config.js'
import { formatMoment, localParts, nextBoundary, phaseAt, windowLabel } from './schedule.js'

const MAX_TIMER_DELAY_MS = 10 * 60 * 1000
const BOUNDARY_CUSHION_MS = 30

/** Fallback notice builder; the host passes one that matches its message schema. */
function defaultNoticeMessage(text) {
  const id = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `peakvalley-${Math.random().toString(36).slice(2)}`
  return {
    id,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'peakvalley', form: 'notice', summary: text },
  }
}

/**
 * @param {object} deps
 * @param {ReturnType<import('./config.js').resolveConfig>} deps.config
 * @param {ReturnType<import('./schedule.js').createSchedule>} deps.schedule
 * @param {ReturnType<import('./store.js').createStore>} deps.store
 * @param {() => number} [deps.now]
 * @param {(message: string) => void} [deps.log]
 * @param {(agent: any) => string} [deps.rootIdOf]
 * @param {() => string[]} [deps.findRunningRootIds]
 * @param {(agent: any, text: string) => void} [deps.appendNotice]
 * @param {(agent: any) => boolean} [deps.isDeepSeekAgent]
 * @param {typeof setTimeout} [deps.setTimer]
 * @param {typeof clearTimeout} [deps.clearTimer]
 * @param {typeof setInterval} [deps.setIntervalFn]
 * @param {typeof clearInterval} [deps.clearIntervalFn]
 */
export function createController(deps) {
  const {
    config,
    schedule,
    store,
    now = () => Date.now(),
    log = () => {},
    rootIdOf = agent => String(agent?.id ?? ''),
    findRunningRootIds = () => [],
    appendNotice = () => {},
    isDeepSeekAgent = agent => {
      try { return isDeepSeekSelection(agent?.model?.current?.(), config.deepseekPattern) } catch { return false }
    },
    buildNoticeMessage = defaultNoticeMessage,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
  } = deps

  /** agentId -> hold record (one parked pre-step per live agent). */
  const holds = new Map()
  /** Root session ids whose turn was already running when peak began. */
  const grace = new Set()
  /** Agent id -> deferred wake record for pending inbox work restored after restart. */
  const pendingWake = new Map()
  /** Agents already sent a restore wake notice (avoids duplicate steer calls). */
  const wakeAttempted = new WeakSet()
  /** Phase observed at the last evaluation (null before start). */
  let lastPeak = null
  let boundaryTimer = null
  let tickTimer = null
  let disposed = false

  function safeLog(message) {
    try { log(message) } catch { /* logging must never break the gate */ }
  }

  function safeRootId(agent) {
    try {
      const id = rootIdOf(agent)
      if (typeof id === 'string' && id !== '') return id
    } catch { /* fall through */ }
    return String(agent?.id ?? '')
  }

  /**
   * Try to append a notice straight into the session log. Returns false when
   * the host cannot append right now (e.g. a brand-new session whose log has
   * no system-message head yet — DSH's log format keeps the first surface node
   * reserved for `system/message`), in which case the notice is deferred and
   * rides along with the resumed step instead.
   */
  function tryAppendNotice(agent, text) {
    try {
      return appendNotice(agent, text) !== false
    } catch (error) {
      safeLog(`[peakvalley] could not append notice: ${String(error)}`)
      return false
    }
  }

  function pausedText(nowMs, phase) {
    return renderTemplate(config.messages.paused, {
      peakWindow: phase && phase.window ? windowLabel(phase.window) : '',
      resumeAt: phase && phase.window ? phase.window.end : '',
      time: localParts(schedule, nowMs).time,
      date: localParts(schedule, nowMs).date,
    })
  }

  function resumedText(nowMs, manual) {
    const local = localParts(schedule, nowMs)
    return renderTemplate(manual ? config.messages.resumedManual : config.messages.resumed, {
      time: local.time,
      date: local.date,
      peakWindow: '',
    })
  }

  function clearParkedMarker(sessionId) {
    try { store.clearParked?.(sessionId) } catch { /* best effort */ }
  }

  function markParkedMarker(sessionId) {
    try { store.markParked?.(sessionId) } catch { /* best effort */ }
  }

  function hasPendingInbox(agent) {
    try {
      const inbox = agent?.inbox
      if (!inbox) return false
      const turn = inbox.nextTurn
      const step = inbox.nextStep
      return (Array.isArray(turn) && turn.length > 0) || (Array.isArray(step) && step.length > 0)
    } catch { return false }
  }

  function isDeepSeekAgentSafe(agent) {
    try { return isDeepSeekAgent(agent) === true } catch { return false }
  }

  /**
   * Wake an idle agent that already has pending inbox work by steering a short
   * resume notice into its next step. Steering (not followup) keeps the notice
   * and the restored pending message in the SAME first step, so the model makes
   * one request and the conversation gets a clear resume marker.
   */
  function wakePendingAgent(agent, manual) {
    if (!agent) return false
    try {
      if (agent.status === 'running') return false
      if (!hasPendingInbox(agent)) return false
      if (wakeAttempted.has(agent)) return false
      const message = buildNoticeMessage(resumedText(now(), manual))
      if (typeof agent.steer === 'function') {
        wakeAttempted.add(agent)
        agent.steer(message)
        return true
      }
      if (typeof agent.followup === 'function') {
        wakeAttempted.add(agent)
        agent.followup(message)
        return true
      }
    } catch (error) {
      safeLog(`[peakvalley] cannot wake pending agent: ${String(error)}`)
    }
    return false
  }

  /**
   * Inspect an agent that was resumed (or registered) and, when it has pending
   * inbox work and belongs to DeepSeek, either wake it immediately (off-peak)
   * or remember it for the next off-peak boundary.
   */
  function considerPendingAgent(agent, opts = {}) {
    if (disposed || !agent) return false
    let id = ''
    try { id = String(agent.id ?? '') } catch { return false }
    if (id === '') return false
    const rootId = safeRootId(agent)
    const marked = Boolean(
      (store.isParked && (store.isParked(id) || store.isParked(rootId))),
    )
    // Sub-agents follow their root session; only recover a child directly when
    // the plugin itself parked that child before the restart.
    if (rootId !== id && !marked) return false
    if (!hasPendingInbox(agent)) {
      pendingWake.delete(id)
      clearParkedMarker(rootId)
      if (rootId !== id) clearParkedMarker(id)
      return false
    }
    if (!isDeepSeekAgentSafe(agent)) {
      pendingWake.delete(id)
      clearParkedMarker(rootId)
      if (rootId !== id) clearParkedMarker(id)
      return false
    }
    const enabled = store.isEnabled(rootId)
    if (!enabled && !marked && opts.manual !== true) {
      pendingWake.delete(id)
      return false
    }
    const manual = !enabled || opts.manual === true
    const phase = phaseAt(schedule, now())
    if (phase.peak) {
      pendingWake.set(id, { agent, rootId, manual })
      return false
    }
    pendingWake.delete(id)
    const started = wakePendingAgent(agent, manual)
    if (started) {
      clearParkedMarker(rootId)
      if (rootId !== id) clearParkedMarker(id)
    }
    return started
  }

  /** Release all restored pending agents once the schedule is off-peak. */
  function wakeAllPending(forceManual = false) {
    for (const [id, entry] of [...pendingWake]) {
      pendingWake.delete(id)
      try {
        const agent = entry.agent
        if (!agent || agent.status === 'running') continue
        if (!hasPendingInbox(agent)) {
          clearParkedMarker(entry.rootId)
          if (entry.rootId !== id) clearParkedMarker(id)
          continue
        }
        if (!isDeepSeekAgentSafe(agent)) {
          clearParkedMarker(entry.rootId)
          if (entry.rootId !== id) clearParkedMarker(id)
          continue
        }
        const started = wakePendingAgent(agent, forceManual || entry.manual)
        if (started) {
          clearParkedMarker(entry.rootId)
          if (entry.rootId !== id) clearParkedMarker(id)
        }
      } catch (error) {
        safeLog(`[peakvalley] pending wake failed: ${String(error)}`)
      }
    }
  }

  /** Park the current pre-step. Never throws; always returns a hold whose `promise` settles. */
  function park(agent, rootId, payload, next, nowMs, phase) {
    const agentId = String(agent.id ?? '')
    const signal = payload ? payload.signal : undefined

    // Defensive: a second park for the same agent cannot happen with a
    // sequential loop, but never leave an earlier promise dangling if it did.
    const previous = holds.get(agentId)
    if (previous) previous.release({ notify: false })

    const hold = {
      agentId,
      rootId,
      turn: payload ? payload.turn : undefined,
      step: payload ? payload.step : undefined,
      parkedAt: nowMs,
      released: false,
      /** Notice texts that could not be appended live and must ride with the resumed step. */
      deferredNotices: [],
      promise: null,
      release: null,
    }
    hold.promise = new Promise(resolve => { hold._resolve = resolve })
    let cleanupAbort = () => {}

    hold.release = ({ notify = true, manual = false } = {}) => {
      if (hold.released) return
      hold.released = true
      if (holds.get(agentId) === hold) holds.delete(agentId)
      cleanupAbort()
      refreshTimerRef()
      if (notify) {
        const text = resumedText(now(), manual)
        if (!tryAppendNotice(agent, text)) hold.deferredNotices.push(text)
        clearParkedMarker(hold.rootId)
        if (hold.agentId !== hold.rootId) clearParkedMarker(hold.agentId)
      } else {
        // Aborted / disposed: nothing will be resumed, so drop queued notices too.
        hold.deferredNotices.length = 0
      }
      let outcome
      try { outcome = next() } catch (error) { outcome = Promise.reject(error) }
      hold._resolve(outcome)
    }

    holds.set(agentId, hold)
    markParkedMarker(rootId)

    if (signal && signal.aborted === true) {
      // Already cancelled before we parked: release immediately without notice.
      clearParkedMarker(rootId)
      hold.release({ notify: false })
      return hold
    }

    ensureBoundaryTimer()
    refreshTimerRef()
    const paused = pausedText(nowMs, phase)
    if (!tryAppendNotice(agent, paused)) hold.deferredNotices.push(paused)

    if (signal && typeof signal.addEventListener === 'function') {
      const onAbort = () => { hold.release({ notify: false }) }
      cleanupAbort = () => {
        try { signal.removeEventListener('abort', onAbort) } catch { /* best effort */ }
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    ensureBoundaryTimer()
    return hold
  }

  /** `agent/pre-step` waterfall listener. */
  async function onPreStep(payload, next) {
    let parked = false
    try {
      if (config.enabled === false) return next()
      const agent = payload ? payload.agent : undefined
      if (!agent) return next()
      if (!isDeepSeekSelection(payload.modelSelection, config.deepseekPattern)) return next()
      const rootId = safeRootId(agent)
      if (!store.isEnabled(rootId)) return next()
      if (payload.step !== 1) return next() // later steps of an in-flight turn always pass
      if (grace.has(rootId)) return next() // in-flight turn when peak began (and its children)
      const nowMs = now()
      const phase = phaseAt(schedule, nowMs)
      if (!phase.peak) return next()
      const hold = park(agent, rootId, payload, next, nowMs, phase)
      parked = true
      const outcome = await hold.promise
      if (hold.deferredNotices.length === 0) return outcome
      const deferred = hold.deferredNotices.splice(0)
      if (!outcome || outcome.kind !== 'enter') return outcome
      // The session had no system-message head when we parked (first turn of a
      // brand-new session), so the notices could not be appended live. They
      // enter the surface with this step, right after its system message and
      // before the claimed user messages.
      const messages = Array.isArray(outcome.messages) ? outcome.messages : []
      return { ...outcome, messages: [...deferred.map(text => buildNoticeMessage(text)), ...messages] }
    } catch (error) {
      safeLog(`[peakvalley] gate error${parked ? ' while resuming' : ', passing through'}: ${String(error && error.stack ? error.stack : error)}`)
      if (parked) throw error
      return next()
    }
  }

  /** Snapshot root sessions with a running turn so they finish across the peak boundary. */
  function snapshotGrace() {
    let ids = []
    try { ids = findRunningRootIds() || [] } catch (error) {
      safeLog(`[peakvalley] grace snapshot failed: ${String(error)}`)
      return
    }
    for (const id of ids) {
      if (typeof id === 'string' && id !== '') grace.add(id)
    }
  }

  function releaseHolds(filter, opts) {
    for (const hold of [...holds.values()]) {
      if (filter && !filter(hold)) continue
      try { hold.release(opts) } catch (error) {
        safeLog(`[peakvalley] hold release failed: ${String(error)}`)
      }
    }
  }

  /** Re-evaluate the schedule and react to a phase change. Idempotent. */
  function syncPhase(trigger = 'tick') {
    if (disposed) return
    try {
      if (config.enabled === false) {
        lastPeak = null
        if (holds.size > 0) releaseHolds(null, { notify: true, manual: true })
        wakeAllPending(true)
        scheduleBoundary()
        return
      }
      const nowMs = now()
      const phase = phaseAt(schedule, nowMs)
      if (phase.peak) {
        if (lastPeak !== true) {
          // Entering peak: turns running right now are allowed to finish.
          snapshotGrace()
        }
        lastPeak = true
      } else {
        lastPeak = false
        if (holds.size > 0) releaseHolds(null, { notify: true, manual: false })
        wakeAllPending(false)
      }
    } catch (error) {
      safeLog(`[peakvalley] syncPhase(${trigger}) failed: ${String(error)}`)
    } finally {
      scheduleBoundary()
    }
  }

  function scheduleBoundary() {
    if (disposed) return
    if (boundaryTimer !== null) {
      try { clearTimer(boundaryTimer) } catch { /* ignore */ }
      boundaryTimer = null
    }
    let delay = 60_000
    try {
      const nowMs = now()
      const boundary = nextBoundary(schedule, nowMs)
      if (boundary) delay = boundary.at - nowMs + BOUNDARY_CUSHION_MS
    } catch (error) {
      safeLog(`[peakvalley] boundary computation failed: ${String(error)}`)
    }
    delay = Math.max(50, Math.min(delay, MAX_TIMER_DELAY_MS))
    try {
      boundaryTimer = setTimer(() => {
        boundaryTimer = null
        syncPhase('boundary')
      }, delay)
      refreshTimerRef()
    } catch (error) {
      safeLog(`[peakvalley] boundary timer failed: ${String(error)}`)
    }
  }

  /**
   * A parked pre-step is a pending promise with no handle of its own: while a
   * hold exists the boundary timer must keep the event loop alive (otherwise a
   * one-shot CLI process would exit silently mid-park). With nothing parked
   * the timers stay unref'd so they never block a shutdown.
   */
  function refreshTimerRef() {
    if (boundaryTimer === null) return
    try {
      if (holds.size > 0) {
        if (typeof boundaryTimer.ref === 'function') boundaryTimer.ref()
      } else if (typeof boundaryTimer.unref === 'function') {
        boundaryTimer.unref()
      }
    } catch { /* ignore */ }
  }

  function ensureBoundaryTimer() {
    if (disposed || boundaryTimer !== null) return
    scheduleBoundary()
  }

  /** `session/event` listener: a grace root's turn ended → grace expires. */
  function onSessionEvent(session, event) {
    try {
      if (!event || event.type !== 'turn/end') return
      const sessionId = String(session && session.id !== undefined ? session.id : '')
      if (sessionId !== '') grace.delete(sessionId)
    } catch (error) {
      safeLog(`[peakvalley] session event handling failed: ${String(error)}`)
    }
  }

  /** `agent/status` listener: an agent that went idle is no longer in flight. */
  function onAgentStatus(payload) {
    try {
      if (!payload || payload.status === 'running') return
      const agent = payload.agent
      if (!agent) return
      grace.delete(String(agent.id ?? ''))
    } catch { /* ignore */ }
  }

  function countHeld(sessionId) {
    let n = 0
    for (const hold of holds.values()) {
      if (hold.rootId === sessionId || hold.agentId === sessionId) n += 1
    }
    return n
  }

  /** Snapshot for the session-panel card and the slash command. */
  function getStatus(sessionId) {
    const id = String(sessionId ?? '')
    const nowMs = now()
    const phase = phaseAt(schedule, nowMs)
    let boundary = null
    try { boundary = nextBoundary(schedule, nowMs) } catch { boundary = null }
    return {
      ok: true,
      pluginEnabled: config.enabled !== false,
      enabled: store.isEnabled(id),
      defaultEnabled: store.defaultEnabled,
      held: countHeld(id) > 0,
      heldCount: countHeld(id),
      phase: phase.peak ? 'peak' : 'offpeak',
      reason: phase.reason,
      window: phase.window ? { start: phase.window.start, end: phase.window.end } : null,
      resumeAt: phase.peak && phase.window ? phase.window.end : null,
      next: boundary
        ? { at: boundary.at, to: boundary.to, label: formatMoment(schedule, boundary.at, nowMs) }
        : null,
      now: nowMs,
      timezone: schedule.timezone,
      peakDays: [...schedule.peakDays].sort((a, b) => a - b),
      windows: schedule.windows.map(w => ({ start: w.start, end: w.end })),
    }
  }

  /**
   * Toggle a session's switch. Turning it off releases any parked turn for the
   * session immediately (with a short notice).
   */
  function setSessionEnabled(sessionId, enabled) {
    const id = String(sessionId)
    const value = store.setEnabled(id, enabled)
    if (!value) {
      releaseHolds(hold => hold.rootId === id || hold.agentId === id, { notify: true, manual: true })
      for (const [agentId, entry] of [...pendingWake]) {
        if (entry.rootId !== id && agentId !== id) continue
        pendingWake.delete(agentId)
        const started = wakePendingAgent(entry.agent, true)
        if (started) {
          clearParkedMarker(entry.rootId)
          if (entry.rootId !== agentId) clearParkedMarker(agentId)
        }
      }
    }
    return value
  }

  function start() {
    syncPhase('start')
    try {
      tickTimer = setIntervalFn(() => syncPhase('tick'), config.tickMs)
      if (tickTimer && typeof tickTimer.unref === 'function') tickTimer.unref()
    } catch (error) {
      safeLog(`[peakvalley] tick timer failed: ${String(error)}`)
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    if (boundaryTimer !== null) {
      try { clearTimer(boundaryTimer) } catch { /* ignore */ }
      boundaryTimer = null
    }
    if (tickTimer !== null) {
      try { clearIntervalFn(tickTimer) } catch { /* ignore */ }
      tickTimer = null
    }
    releaseHolds(null, { notify: false })
    holds.clear()
    grace.clear()
    pendingWake.clear()
  }

  return {
    onPreStep,
    onSessionEvent,
    onAgentStatus,
    syncPhase,
    considerPendingAgent,
    wakeAllPending,
    getStatus,
    setSessionEnabled,
    start,
    dispose,
    // exposed for tests / diagnostics
    _holds: holds,
    _grace: grace,
    _pendingWake: pendingWake,
  }
}