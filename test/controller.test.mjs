import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { resolveConfig, isDeepSeekSelection, renderTemplate, DEFAULT_CONFIG } from '../lib/config.js'
import { createSchedule, localParts } from '../lib/schedule.js'
import { createStore } from '../lib/store.js'
import { createController } from '../lib/controller.js'

test('resolveConfig merges defaults and coerces bad values', () => {
  const d = resolveConfig(undefined)
  assert.equal(d.enabled, true)
  assert.equal(d.timezone, 'Asia/Shanghai')
  assert.deepEqual(d.peakDays, [1, 2, 3, 4, 5])
  assert.equal(d.peakWindows.length, 2)
  assert.equal(d.messages.paused, DEFAULT_CONFIG.messages.paused)

  const c = resolveConfig({
    enabled: false, timezone: 'UTC', peakDays: [1, 3], tickMs: 5, deepseekPattern: '',
    holidayDates: ['2026-12-25', 7],
    messages: { paused: 'wait until {resumeAt}', resumed: '' },
    peakWindows: [{ start: '10:00', end: '11:00' }],
  })
  assert.equal(c.enabled, false)
  assert.equal(c.timezone, 'UTC')
  assert.deepEqual(c.peakDays, [1, 3])
  assert.equal(c.tickMs, 1000) // clamped up
  assert.equal(c.deepseekPattern, 'deepseek') // empty → default
  assert.deepEqual(c.holidayDates, ['2026-12-25', 7])
  assert.equal(c.messages.paused, 'wait until {resumeAt}')
  assert.equal(c.messages.resumed, DEFAULT_CONFIG.messages.resumed) // empty → default
  assert.deepEqual(c.peakWindows, [{ start: '10:00', end: '11:00' }])
})

test('isDeepSeekSelection matches provider or model ids', () => {
  assert.equal(isDeepSeekSelection({ provider: 'deepseek-official', model: 'deepseek-flash' }), true)
  assert.equal(isDeepSeekSelection({ provider: 'deepseek-account', model: 'deepseek-v4-pro' }), true)
  assert.equal(isDeepSeekSelection({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }), true)
  assert.equal(isDeepSeekSelection({ provider: 'WorkBuddy', model: 'DeepSeek-V4' }), true)
  assert.equal(isDeepSeekSelection({ provider: 'volcengine', model: 'doubao-seed-1.6' }), false)
  assert.equal(isDeepSeekSelection({ provider: 'openai', model: 'gpt-5' }), false)
  assert.equal(isDeepSeekSelection(null), false)
  assert.equal(isDeepSeekSelection({}), false)
  assert.equal(isDeepSeekSelection({ provider: 'x', model: 'deepseek-x' }, 'qwen'), false)
})

test('renderTemplate replaces known placeholders only', () => {
  assert.equal(renderTemplate('A {a} B {b}', { a: 1 }), 'A 1 B {b}')
  assert.equal(renderTemplate('x {time} y', { time: '09:00' }), 'x 09:00 y')
  assert.equal(renderTemplate('plain', {}), 'plain')
})

test('renderTemplate with regex-special replacement values is literal', () => {
  assert.equal(renderTemplate('{w}', { w: '$& $1' }), '$& $1')
})

/** Deterministic fake timer environment. */
class FakeClock {
  constructor(t) {
    this.t = t
    this.timeouts = new Map()
    this.intervals = new Map()
    this.seq = 1
  }
  now = () => this.t
  setTimeout = (fn, delay) => {
    const id = this.seq++
    this.timeouts.set(id, { fn, at: this.t + delay })
    return { id, unref() {} }
  }
  clearTimeout = handle => { this.timeouts.delete(handle.id) }
  setInterval = (fn, delay) => {
    const id = this.seq++
    this.intervals.set(id, { fn, next: this.t + delay, delay })
    return { id, unref() {} }
  }
  clearInterval = handle => { this.intervals.delete(handle.id) }
  advance(ms) {
    const end = this.t + ms
    let guard = 0
    while (guard++ < 10000) {
      let best = null
      for (const [id, tm] of this.timeouts) {
        if (tm.at <= end && (best === null || tm.at < best.at)) best = { kind: 'timeout', id, at: tm.at, fn: tm.fn }
      }
      for (const [id, iv] of this.intervals) {
        if (iv.next <= end && (best === null || iv.next < best.at)) best = { kind: 'interval', id, at: iv.next, fn: iv.fn }
      }
      if (best === null) break
      this.t = best.at
      if (best.kind === 'timeout') this.timeouts.delete(best.id)
      else {
        const iv = this.intervals.get(best.id)
        iv.next += iv.delay
      }
      best.fn()
    }
    this.t = end
  }
}

function cst(y, mo, d, h = 0, mi = 0, s = 0) {
  return Date.UTC(y, mo - 1, d, h - 8, mi, s)
}

function makeAgent(id, { provider = 'deepseek-official', model = 'deepseek-v4-flash', notices } = {}) {
  const sink = notices ?? []
  return {
    id,
    status: 'running',
    notices: sink,
    model: { current: () => ({ provider, model }) },
    session: {
      id,
      append(type, data) {
        if (type === 'user/message') sink.push({ type, text: data.content[0].text, source: data.source, id: data.id })
      },
    },
  }
}

function setup({ startMs, config = {}, store: storeOverride, agents = [], appendNotice } = {}) {
  const clock = new FakeClock(startMs)
  const cfg = resolveConfig(config)
  const schedule = createSchedule(cfg)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peakvalley-test-'))
  const store = storeOverride ?? createStore({ filePath: path.join(dir, 'state.json'), defaultEnabled: cfg.defaultSessionEnabled })
  const runningRoots = new Set()
  const rootMap = new Map()
  const controller = createController({
    config: cfg,
    schedule,
    store,
    now: clock.now,
    log: () => {},
    rootIdOf: agent => rootMap.get(String(agent.id)) ?? String(agent.id),
    findRunningRootIds: () => [...runningRoots],
    appendNotice: appendNotice ?? ((agent, text) => {
      agent.session.append('user/message', { role: 'user', content: [{ type: 'text', text }], source: { kind: 'peakvalley', form: 'notice' } })
      return true
    }),
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    setIntervalFn: clock.setInterval,
    clearIntervalFn: clock.clearInterval,
  })
  controller.start()
  return { clock, controller, store, schedule, runningRoots, rootMap, agents }
}

function preStep(controller, agent, overrides = {}, decision = { kind: 'enter' }) {
  const payload = {
    agent,
    messages: [],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
    modelSelection: agent.model.current(),
    ...overrides,
  }
  const state = { nextCalls: 0 }
  const promise = controller.onPreStep(payload, () => {
    state.nextCalls += 1
    return decision
  })
  return { promise, state, payload }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('off-peak: pre-step passes straight through', async () => {
  const { controller } = setup({ startMs: cst(2026, 12, 17, 8, 0, 0) })
  const agent = makeAgent('s1')
  const { promise, state } = preStep(controller, agent)
  const decision = await promise
  assert.deepEqual(decision, { kind: 'enter' })
  assert.equal(state.nextCalls, 1)
  assert.equal(agent.notices.length, 0)
})

test('peak: new turn is parked, notice inserted, resumed automatically at the off-peak boundary', async () => {
  const { controller, clock } = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  const agent = makeAgent('s1')
  const { promise, state } = preStep(controller, agent)
  await tick()
  assert.equal(state.nextCalls, 0) // parked: no model request yet
  assert.equal(agent.notices.length, 1)
  assert.match(agent.notices[0].text, /峰时/)
  assert.match(agent.notices[0].text, /09:00–12:00/)
  assert.match(agent.notices[0].text, /12:00/)
  assert.equal(agent.notices[0].source.kind, 'peakvalley')
  assert.equal(agent.notices[0].source.form, 'notice')
  assert.equal(controller._holds.size, 1)

  // still parked one second before noon
  clock.advance(cst(2026, 12, 17, 11, 59, 59) - clock.t)
  await tick()
  assert.equal(state.nextCalls, 0)

  // crosses the 12:00 boundary → released without any user action
  clock.advance(1500)
  await tick()
  const decision = await promise
  assert.deepEqual(decision, { kind: 'enter' })
  assert.equal(state.nextCalls, 1)
  assert.equal(controller._holds.size, 0)
  assert.equal(agent.notices.length, 2)
  assert.match(agent.notices[1].text, /谷时/)
  assert.equal(localParts(controller._schedule ?? { timezone: 'Asia/Shanghai' }, clock.now()).time >= '12:00', true)
})

test('deferred notices: a session without a system head gets the notices with the resumed step', async () => {
  // Simulate a brand-new session: the host refuses a live append before the
  // first system/message (DSH reserves the first surface node for it).
  const { controller, clock } = setup({
    startMs: cst(2026, 12, 17, 10, 0, 0),
    appendNotice: () => false,
  })
  const agent = makeAgent('fresh')
  const claimed = { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }
  const { promise, state } = preStep(controller, agent, {}, { kind: 'enter', messages: [claimed] })
  await tick()
  assert.equal(state.nextCalls, 0)
  assert.equal(agent.notices.length, 0) // nothing appended live
  assert.equal(controller._holds.size, 1)

  clock.advance(cst(2026, 12, 17, 12, 0, 1) - clock.t)
  await tick()
  assert.equal(agent.notices.length, 0) // still deferred at release time
  const decision = await promise
  assert.equal(state.nextCalls, 1)
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 3)
  assert.match(decision.messages[0].content[0].text, /峰时/)
  assert.match(decision.messages[1].content[0].text, /谷时/)
  assert.deepEqual(decision.messages[2], claimed)
  for (const message of decision.messages.slice(0, 2)) {
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, 'peakvalley')
    assert.equal(message.source.form, 'notice')
    assert.equal(typeof message.id, 'string')
  }
})

test('deferred notices are dropped when the parked turn is aborted', async () => {
  const { controller } = setup({
    startMs: cst(2026, 12, 17, 10, 0, 0),
    appendNotice: () => false,
  })
  const agent = makeAgent('fresh-abort')
  const abort = new AbortController()
  const { promise, state } = preStep(controller, agent, { signal: abort.signal }, { kind: 'enter', messages: [] })
  await tick()
  abort.abort({ kind: 'user' })
  const decision = await promise
  assert.deepEqual(decision, { kind: 'enter', messages: [] })
  assert.equal(state.nextCalls, 1)
  assert.equal(agent.notices.length, 0)
})

test('peak: steps after the first of an in-flight turn are never held', async () => {
  const { controller } = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  const agent = makeAgent('s1')
  const { promise, state } = preStep(controller, agent, { step: 2 })
  assert.deepEqual(await promise, { kind: 'enter' })
  assert.equal(state.nextCalls, 1)
  assert.equal(agent.notices.length, 0)
})

test('non-DeepSeek models are unaffected at peak', async () => {
  const { controller } = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  const doubao = makeAgent('s-doubao', { provider: 'volcengine', model: 'doubao-seed-1.6' })
  const opened = preStep(controller, doubao)
  assert.deepEqual(await opened.promise, { kind: 'enter' })
  assert.equal(opened.state.nextCalls, 1)
  assert.equal(doubao.notices.length, 0)

  // a third-party gateway serving a DeepSeek model is still covered
  const workbuddy = makeAgent('s-wb', { provider: 'workbuddy', model: 'deepseek-v4.1-flash' })
  const held = preStep(controller, workbuddy)
  await tick()
  assert.equal(held.state.nextCalls, 0)
  assert.equal(workbuddy.notices.length, 1)
})

test('session switch: off passes through, on parks; toggle off releases a parked turn', async () => {
  const { controller } = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  controller.setSessionEnabled('s1', false)
  const agent = makeAgent('s1')
  const a = preStep(controller, agent)
  assert.deepEqual(await a.promise, { kind: 'enter' })

  controller.setSessionEnabled('s1', true)
  const b = preStep(controller, agent, { turn: 2 })
  await tick()
  assert.equal(b.state.nextCalls, 0)
  assert.equal(controller._holds.size, 1)

  controller.setSessionEnabled('s1', false)
  await tick()
  assert.deepEqual(await b.promise, { kind: 'enter' })
  assert.equal(b.state.nextCalls, 1)
  assert.equal(controller._holds.size, 0)
  assert.match(agent.notices.at(-1).text, /已关闭/)
})

test('grace: a turn already running when peak begins finishes; the next turn is parked', async () => {
  const h = setup({ startMs: cst(2026, 12, 17, 8, 50, 0) })
  const agent = makeAgent('s1')
  h.runningRoots.add('s1') // running before peak

  // at 08:50 off-peak — passes
  const early = preStep(h.controller, agent, { turn: 1 })
  assert.deepEqual(await early.promise, { kind: 'enter' })

  // cross 09:00 → grace snapshot includes s1
  h.clock.advance(cst(2026, 12, 17, 9, 0, 1) - h.clock.t)
  assert.equal(h.controller._grace.has('s1'), true)

  // step 3 of the in-flight turn passes (step > 1)
  const mid = preStep(h.controller, agent, { turn: 1, step: 3 })
  assert.deepEqual(await mid.promise, { kind: 'enter' })

  // even a brand new turn for the grace root passes while its old turn is open
  const spawn = preStep(h.controller, agent, { turn: 1, step: 1 })
  assert.deepEqual(await spawn.promise, { kind: 'enter' })

  // the running turn ends → grace expires → next turn is parked
  h.controller.onSessionEvent(agent.session, { type: 'turn/end', data: { turn: 1 } })
  assert.equal(h.controller._grace.has('s1'), false)
  const next = preStep(h.controller, agent, { turn: 2, step: 1 })
  await tick()
  assert.equal(next.state.nextCalls, 0)
  assert.equal(h.controller._holds.size, 1)

  // 12:00 releases it
  h.clock.advance(cst(2026, 12, 17, 12, 0, 1) - h.clock.t)
  await tick()
  assert.deepEqual(await next.promise, { kind: 'enter' })
})

test('sub-agent: inherits the root grace window and the root session switch', async () => {
  const h = setup({ startMs: cst(2026, 12, 17, 8, 50, 0) })
  h.rootMap.set('child-1', 'root-1')
  h.runningRoots.add('root-1')
  const child = makeAgent('child-1')

  h.clock.advance(cst(2026, 12, 17, 9, 0, 1) - h.clock.t) // enters peak with root-1 in flight
  const allowed = preStep(h.controller, child)
  assert.deepEqual(await allowed.promise, { kind: 'enter' })

  // root turn finished → child's new turn is now parked under the root id
  h.controller.onSessionEvent({ id: 'root-1' }, { type: 'turn/end' })
  const parked = preStep(h.controller, child, { turn: 2 })
  await tick()
  assert.equal(parked.state.nextCalls, 0)
  assert.equal(h.controller._holds.size, 1)

  // toggling the root switch off releases the child's parked turn
  h.controller.setSessionEnabled('root-1', false)
  await tick()
  assert.deepEqual(await parked.promise, { kind: 'enter' })
})

test('abort while parked: the waterfall resolves so the loop can end the turn cleanly', async () => {
  const { controller } = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  const agent = makeAgent('s1')
  const ac = new AbortController()
  const { promise, state } = preStep(controller, agent, { signal: ac.signal })
  await tick()
  assert.equal(state.nextCalls, 0)
  ac.abort()
  await tick()
  assert.equal(state.nextCalls, 1)
  await promise
  assert.equal(controller._holds.size, 0)
  // only the paused notice; no "resumed" notice on a user cancel
  assert.equal(agent.notices.length, 1)
})

test('sleep / clock jump: a stale hold is released by the next evaluation', async () => {
  const h = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  const agent = makeAgent('s1')
  const p = preStep(h.controller, agent)
  await tick()
  assert.equal(p.state.nextCalls, 0)

  // simulate the machine sleeping across the boundary: jump the wall clock and
  // let the safety-net evaluation run, without firing the boundary timer.
  h.clock.t = cst(2026, 12, 17, 13, 30, 0)
  h.controller.syncPhase('tick')
  await tick()
  assert.deepEqual(await p.promise, { kind: 'enter' })
  assert.equal(p.state.nextCalls, 1)
  assert.equal(h.controller._holds.size, 0)
})

test('restart during off-peak after a peak: nothing is stuck; a fresh controller holds only at peak', async () => {
  const peak = setup({ startMs: cst(2026, 12, 17, 17, 59, 0) })
  const a1 = makeAgent('s1')
  const p = preStep(peak.controller, a1)
  await tick()
  assert.equal(p.state.nextCalls, 0)

  // "restart": brand-new controller, same store, 30 seconds later (18:00:30 → off-peak)
  peak.controller.dispose()
  await tick()
  // dispose releases parked steps so the turn is not left hanging in the old process
  assert.equal(p.state.nextCalls, 1)

  const store2 = createStore({ filePath: peak.store.filePath, defaultEnabled: true })
  const h2 = setup({ startMs: cst(2026, 12, 17, 18, 0, 30), store: store2 })
  const a2 = makeAgent('s1')
  const q = preStep(h2.controller, a2)
  assert.deepEqual(await q.promise, { kind: 'enter' })

  // …and during the same evening's peak it would hold again
  const h3 = setup({ startMs: cst(2026, 12, 18, 9, 30, 0), store: store2 })
  const a3 = makeAgent('s1')
  const r = preStep(h3.controller, a3)
  await tick()
  assert.equal(r.state.nextCalls, 0)
})

test('disabled plugin passes everything through and releases parked turns', async () => {
  const h = setup({ startMs: cst(2026, 12, 17, 10, 0, 0), config: { enabled: false } })
  const agent = makeAgent('s1')
  const p = preStep(h.controller, agent)
  assert.deepEqual(await p.promise, { kind: 'enter' })
  assert.equal(agent.notices.length, 0)
})

test('fail-open: an exception inside the gate still calls next exactly once', async () => {
  const clock = new FakeClock(cst(2026, 12, 17, 10, 0, 0))
  const cfg = resolveConfig({})
  const brokenStore = {
    defaultEnabled: true,
    isEnabled() { throw new Error('boom') },
    setEnabled() { return true },
  }
  const controller = createController({
    config: cfg,
    schedule: createSchedule(cfg),
    store: brokenStore,
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    setIntervalFn: clock.setInterval,
    clearIntervalFn: clock.clearInterval,
  })
  controller.start()
  const agent = makeAgent('s1')
  const p = preStep(controller, agent)
  assert.deepEqual(await p.promise, { kind: 'enter' })
  assert.equal(p.state.nextCalls, 1)
})

test('getStatus reports phase, next boundary and held state', async () => {
  const { controller } = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  let s = controller.getStatus('s1')
  assert.equal(s.phase, 'peak')
  assert.equal(s.enabled, true)
  assert.equal(s.held, false)
  assert.deepEqual(s.window, { start: '09:00', end: '12:00' })
  assert.equal(s.resumeAt, '12:00')
  assert.equal(s.next.to, 'offpeak')
  assert.equal(s.next.label, '12:00')
  assert.equal(s.timezone, 'Asia/Shanghai')

  const agent = makeAgent('s1')
  preStep(controller, agent)
  await tick()
  s = controller.getStatus('s1')
  assert.equal(s.held, true)
  assert.equal(s.heldCount, 1)
  assert.equal(controller.getStatus('other').held, false)

  controller.setSessionEnabled('s1', false)
  assert.equal(controller.getStatus('s1').enabled, false)
  assert.equal(controller.getStatus('s1').held, false)
  assert.equal(controller.getStatus('other').enabled, true)
})

test('status at off-peak lists the next peak across a weekend', async () => {
  const { controller } = setup({ startMs: cst(2026, 12, 18, 19, 0, 0) }) // Friday evening
  const s = controller.getStatus('s1')
  assert.equal(s.phase, 'offpeak')
  assert.equal(s.next.to, 'peak')
  assert.equal(s.next.label, '12-21 09:00')
  assert.equal(s.resumeAt, null)
})
function makePendingAgent(id, { provider = 'deepseek-official', model = 'deepseek-flash', pending = 1 } = {}) {
  let nextTurn = Array.from({ length: pending }, (_, i) => ({
    id: `pending-${i}`,
    role: 'user',
    content: [{ type: 'text', text: `pending message ${i}` }],
    source: { kind: 'user' },
  }))
  let nextStep = []
  const steered = []
  const agent = {
    id,
    status: 'idle',
    notices: steered,
    model: { current: () => ({ provider, model }) },
    get inbox() { return { nextTurn, nextStep } },
    steer(message) {
      steered.push(message)
      nextStep = [...nextStep, message]
      agent.status = 'running'
    },
    followup(message) {
      steered.push(message)
      nextTurn = [...nextTurn, message]
      agent.status = 'running'
    },
  }
  return agent
}

test('recovery: restored pending inbox is woken with a resume notice when off-peak', async () => {
  const h = setup({ startMs: cst(2026, 12, 17, 12, 30, 0) })
  h.store.markParked('s1')
  const agent = makePendingAgent('s1')
  assert.equal(h.controller.considerPendingAgent(agent), true)
  assert.equal(agent.status, 'running')
  assert.equal(agent.notices.length, 1)
  assert.match(agent.notices[0].content[0].text, /谷时/)
  assert.equal(agent.notices[0].source.kind, 'peakvalley')
  assert.equal(agent.notices[0].source.form, 'notice')
  assert.equal(h.store.isParked('s1'), false)
  // idempotent: the same agent is never steered twice
  assert.equal(h.controller.considerPendingAgent(agent), false)
  assert.equal(agent.notices.length, 1)
})

test('recovery: pending inbox restored during peak waits for the off-peak boundary', async () => {
  const h = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  h.store.markParked('s1')
  const agent = makePendingAgent('s1')
  assert.equal(h.controller.considerPendingAgent(agent), false)
  assert.equal(agent.status, 'idle')
  assert.equal(agent.notices.length, 0)
  assert.equal(h.controller._pendingWake.has('s1'), true)
  assert.equal(h.store.isParked('s1'), true)

  // sleep across noon; the safety tick (or boundary) wakes the restored agent
  h.clock.t = cst(2026, 12, 17, 12, 0, 1)
  h.controller.syncPhase('tick')
  assert.equal(agent.status, 'running')
  assert.equal(agent.notices.length, 1)
  assert.match(agent.notices[0].content[0].text, /谷时/)
  assert.equal(h.controller._pendingWake.size, 0)
  assert.equal(h.store.isParked('s1'), false)
})

test('recovery: non-DeepSeek pending inbox is untouched', () => {
  const h = setup({ startMs: cst(2026, 12, 17, 12, 30, 0) })
  h.store.markParked('other')
  const agent = makePendingAgent('other', { provider: 'volcengine', model: 'doubao-seed-1.6' })
  assert.equal(h.controller.considerPendingAgent(agent), false)
  assert.equal(agent.status, 'idle')
  assert.equal(agent.notices.length, 0)
  assert.equal(h.store.isParked('other'), false)
})

test('recovery: a session whose switch is off is not woken unless the plugin had parked it', () => {
  const h = setup({ startMs: cst(2026, 12, 17, 12, 30, 0) })
  h.store.setEnabled('s-off', false)
  const unmarked = makePendingAgent('s-off')
  assert.equal(h.controller.considerPendingAgent(unmarked), false)
  assert.equal(unmarked.notices.length, 0)

  // turning the switch off while a parked marker exists releases it manually
  h.store.markParked('s-off')
  const marked = makePendingAgent('s-off-2')
  h.store.setEnabled('s-off-2', false)
  h.store.markParked('s-off-2')
  assert.equal(h.controller.considerPendingAgent(marked), true)
  assert.match(marked.notices[0].content[0].text, /已关闭/)
  assert.equal(h.store.isParked('s-off-2'), false)
})

test('recovery: toggling a deferred peak-restored session off wakes it immediately', () => {
  const h = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  h.store.markParked('s1')
  const agent = makePendingAgent('s1')
  h.controller.considerPendingAgent(agent)
  assert.equal(agent.status, 'idle')
  h.controller.setSessionEnabled('s1', false)
  assert.equal(agent.status, 'running')
  assert.match(agent.notices[0].content[0].text, /已关闭/)
  assert.equal(h.controller._pendingWake.size, 0)
  assert.equal(h.store.isParked('s1'), false)
})

test('parking writes a persistent parked marker; a real release clears it; dispose keeps it for restart', async () => {
  const h = setup({ startMs: cst(2026, 12, 17, 10, 0, 0) })
  const agent = makeAgent('s1')
  const p = preStep(h.controller, agent)
  await tick()
  assert.equal(h.store.isParked('s1'), true)
  // simulate crash/dispose: the hold resolves without notice, marker survives
  h.controller.dispose()
  await tick()
  assert.equal(h.store.isParked('s1'), true)

  const h2 = setup({ startMs: cst(2026, 12, 17, 10, 0, 0), store: createStore({ filePath: h.store.filePath, defaultEnabled: true }) })
  const agent2 = makeAgent('s2')
  const p2 = preStep(h2.controller, agent2)
  await tick()
  assert.equal(h2.store.isParked('s2'), true)
  h2.clock.advance(cst(2026, 12, 17, 12, 0, 1) - h2.clock.t)
  await tick()
  assert.deepEqual(await p2.promise, { kind: 'enter' })
  assert.equal(h2.store.isParked('s2'), false)
})
