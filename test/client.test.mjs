import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const clientSource = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve))
}

function sameDeps(a, b) {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false
  }
  return true
}

function createClientHarness(respond) {
  let definition
  const calls = []
  const intervals = new Map()
  const clearedIntervals = []
  const registrations = []
  const injected = []
  const effectCleanups = []
  const locales = {}
  let nextIntervalId = 1

  const sandbox = {
    window: { __ModuleLoader__: { load(d) { definition = d } } },
    encodeURIComponent,
    setInterval: (fn, ms) => {
      const id = nextIntervalId++
      intervals.set(id, { fn, ms })
      return id
    },
    clearInterval: id => {
      clearedIntervals.push(id)
      intervals.delete(id)
    },
    setTimeout,
    clearTimeout,
    console,
    fetch: async (url, options) => {
      calls.push({ url, options })
      const body = await respond(url, options)
      if (body && body.__httpError) {
        return { ok: false, status: body.status, json: async () => body.body ?? {} }
      }
      return { ok: true, status: 200, json: async () => body }
    },
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' })
  assert.ok(definition && typeof definition.factory === 'function')

  // Minimal multi-instance hooks runtime. Each component instance keeps its own
  // hook cells; effects run after render and re-run only when deps change.
  let currentInstance = null
  let hookIndex = 0
  const React = {
    createElement(type, props, ...children) {
      return {
        type,
        props: props ?? {},
        children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false),
      }
    },
    useState(initial) {
      const instance = currentInstance
      const index = hookIndex++
      if (!instance.cells.has(index)) {
        instance.cells.set(index, { kind: 'state', value: typeof initial === 'function' ? initial() : initial })
      }
      const cell = instance.cells.get(index)
      const setValue = value => {
        const next = typeof value === 'function' ? value(cell.value) : value
        if (!Object.is(next, cell.value)) cell.value = next
      }
      return [cell.value, setValue]
    },
    useEffect(fn, deps) {
      const instance = currentInstance
      const index = hookIndex++
      let cell = instance.cells.get(index)
      if (!cell) {
        cell = { kind: 'effect', deps: undefined, cleanup: null, hasRun: false }
        instance.cells.set(index, cell)
      }
      const changed = !cell.hasRun || deps === undefined || !sameDeps(cell.deps, deps)
      if (changed) instance.pendingEffects.push({ cell, fn, deps })
    },
    useRef(initial) {
      const instance = currentInstance
      const index = hookIndex++
      if (!instance.cells.has(index)) instance.cells.set(index, { kind: 'ref', current: initial })
      return instance.cells.get(index)
    },
  }

  const plugin = definition.factory(id => {
    if (id === 'react') return React
    throw new Error(`unexpected require: ${id}`)
  })
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effectCleanups.push(dispose)
    },
    locale: {
      register: (ns, dictionaries) => {
        locales[ns] = dictionaries
        return () => {}
      },
      bind: () => key => key,
    },
    slots: {
      inject(name, cb) {
        injected.push(name)
        cb()
      },
      register(meta, component) {
        registrations.push({ meta, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)

  const instances = new Map()

  function renderInstance(instance) {
    const previousInstance = currentInstance
    const previousIndex = hookIndex
    currentInstance = instance
    hookIndex = 0
    instance.pendingEffects = []
    let tree
    try {
      tree = instance.Component(instance.props)
    } finally {
      currentInstance = previousInstance
      hookIndex = previousIndex
    }
    const effects = instance.pendingEffects
    instance.pendingEffects = []
    for (const effect of effects) {
      if (typeof effect.cell.cleanup === 'function') effect.cell.cleanup()
      const cleanup = effect.fn()
      effect.cell.cleanup = typeof cleanup === 'function' ? cleanup : null
      effect.cell.deps = effect.deps
      effect.cell.hasRun = true
    }
    instance.tree = tree
    return tree
  }

  function mount(slotName, props = {}) {
    const registration = registrations.find(item => item.meta.name === slotName)
    assert.ok(registration, `slot ${slotName} should be registered`)
    const instance = {
      slotName,
      Component: registration.component,
      meta: registration.meta,
      props,
      cells: new Map(),
      pendingEffects: [],
      tree: null,
    }
    instances.set(slotName, instance)
    return renderInstance(instance)
  }

  function render(slotName) {
    const instance = instances.get(slotName)
    assert.ok(instance, `slot ${slotName} should be mounted`)
    return renderInstance(instance)
  }

  function renderAll() {
    const trees = {}
    for (const [slotName, instance] of instances) trees[slotName] = renderInstance(instance)
    return trees
  }

  function unmount(slotName) {
    const instance = instances.get(slotName)
    if (!instance) return
    for (const cell of instance.cells.values()) {
      if (cell.kind === 'effect' && typeof cell.cleanup === 'function') {
        cell.cleanup()
        cell.cleanup = null
      }
    }
    instances.delete(slotName)
  }

  async function tickPoll() {
    for (const interval of Array.from(intervals.values())) interval.fn()
    await flush()
  }

  function dispose() {
    for (const slotName of Array.from(instances.keys())) unmount(slotName)
    for (const cleanup of effectCleanups.splice(0)) cleanup()
  }

  return {
    calls,
    intervals,
    clearedIntervals,
    registrations,
    injected,
    locales,
    mount,
    render,
    renderAll,
    unmount,
    tickPoll,
    dispose,
  }
}

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) findAll(child, predicate, out)
  return out
}

function find(node, predicate) {
  return findAll(node, predicate)[0] ?? null
}

function collectText(node) {
  if (typeof node === 'string') return node
  if (!node || typeof node !== 'object') return ''
  return (node.children ?? []).map(collectText).join(' ')
}

function isQuickSwitch(node) {
  return node.type === 'button' && node.props.role === 'switch' && Object.hasOwn(node.props, 'data-peakvalley-quick')
}

function isPanelSwitch(node) {
  return node.type === 'button' && node.props.role === 'switch' && !Object.hasOwn(node.props, 'data-peakvalley-quick')
}

const translate = (key, vars) => vars ? `${key}:${JSON.stringify(vars)}` : key

function translateFrom(dict) {
  return (key, vars) => {
    let text = dict[key] ?? key
    if (vars) {
      for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value))
    }
    return text
  }
}

function quickParts(node) {
  const spans = findAll(node, child => child.type === 'span' && child.props['aria-hidden'] !== true)
  return spans.map(span => ({ text: collectText(span), style: span.props.style }))
}

const httpError = (status, body = {}) => ({ __httpError: true, status, body })

const baseState = {
  ok: true,
  pluginEnabled: true,
  enabled: true,
  phase: 'peak',
  held: false,
  heldCount: 0,
  deepseek: true,
  window: { start: '09:00', end: '12:00' },
  next: { label: '12:00' },
}

test('client registers the quick composer switch and the session-panel section', () => {
  const harness = createClientHarness(() => baseState)
  assert.deepEqual(harness.injected, ['conversation.session.panel.section', 'conversation.input.left'])
  const section = harness.registrations.find(item => item.meta.name === 'conversation.session.panel.section')
  const quick = harness.registrations.find(item => item.meta.name === 'conversation.input.left')
  assert.equal(section.meta.id, 'peakvalley')
  assert.equal(section.meta.order, 40)
  assert.equal(section.meta.locale, 'peakvalley')
  assert.equal(quick.meta.id, 'peakvalley-quick')
  assert.equal(quick.meta.locale, 'peakvalley')
  assert.equal(quick.meta.name, 'conversation.input.left')
  harness.dispose()
})

test('quick switch renders in conversation.input.left and uses document-relative endpoints under a proxy mount', async () => {
  const harness = createClientHarness((url, options) => {
    if (options && options.method === 'POST') {
      const body = JSON.parse(options.body)
      return { ...baseState, enabled: body.enabled }
    }
    return baseState
  })
  const props = { sessionId: 'sess/1', t: translate }

  const tree = harness.mount('conversation.input.left', props)
  await flush()
  const rendered = harness.render('conversation.input.left')
  const quick = find(rendered, isQuickSwitch)
  assert.ok(quick, 'quick switch should render')
  assert.equal(quick.props['aria-checked'], true)
  assert.equal(quick.props.title, 'phase.peak · toggle.desc.on')
  assert.deepEqual(quickParts(quick).map(part => part.text), ['quick.state.peak'])
  assert.match(collectText(rendered), /quick\.state\.peak/)
  assert.doesNotMatch(collectText(rendered), /quick\.label/)

  assert.equal(harness.calls[0].url, 'peakvalley/state?session=sess%2F1')
  assert.equal(harness.calls[0].url.startsWith('/'), false)
  assert.equal(/(?:https?:)?\/\//.test(harness.calls[0].url), false)
  assert.equal(new URL(harness.calls[0].url, 'https://gateway.example/proxy/dsh/').pathname, '/proxy/dsh/peakvalley/state')

  const before = harness.calls.length
  await quick.props.onClick()
  await flush()
  const post = harness.calls.slice(before).find(call => call.options && call.options.method === 'POST')
  assert.ok(post, 'quick switch should POST to the relative toggle endpoint')
  assert.equal(post.url, 'peakvalley/toggle')
  assert.equal(post.url.startsWith('/'), false)
  assert.equal(new URL(post.url, 'https://gateway.example/proxy/dsh/').pathname, '/proxy/dsh/peakvalley/toggle')
  assert.deepEqual(JSON.parse(post.options.body), { session: 'sess/1', enabled: false })

  const after = harness.render('conversation.input.left')
  assert.equal(find(after, isQuickSwitch).props['aria-checked'], false)
  assert.equal(find(after, isQuickSwitch).props['data-peakvalley-status'], 'quick.state.off')
  harness.dispose()
})

test('quick switch state copy is a two-character Chinese word per state with concise English labels', () => {
  const harness = createClientHarness(() => baseState)
  const { zh, en } = harness.locales.peakvalley
  const expectedZh = {
    'quick.state.peak': '暂停',
    'quick.state.offpeak': '继续',
    'quick.state.off': '直通',
    'quick.state.paused': '等待',
    'quick.state.unaffected': '豁免',
    'quick.state.disabled': '停用',
    'quick.state.loading': '读取',
    'quick.state.error': '重试',
    'quick.state.retry': '重试',
    'quick.state.toggleFailed': '失败',
  }
  const expectedEn = {
    'quick.state.peak': 'Pause',
    'quick.state.offpeak': 'Continue',
    'quick.state.off': 'Bypass',
    'quick.state.paused': 'Wait',
    'quick.state.unaffected': 'Exempt',
    'quick.state.disabled': 'Disabled',
    'quick.state.loading': 'Loading',
    'quick.state.error': 'Retry',
    'quick.state.retry': 'Retry',
    'quick.state.toggleFailed': 'Failed',
  }
  for (const key of Object.keys(zh).filter(key => key.startsWith('quick.state.'))) {
    assert.equal(Array.from(zh[key]).length, 2, `${key} should be exactly two characters`)
    assert.doesNotMatch(zh[key], /[开关]/, `${key} should not repeat the old 开/关 wording`)
  }
  assert.deepEqual(
    Object.fromEntries(Object.keys(expectedZh).map(key => [key, zh[key]])),
    expectedZh,
  )
  assert.deepEqual(
    Object.fromEntries(Object.keys(expectedEn).map(key => [key, en[key]])),
    expectedEn,
  )
  assert.equal(Object.hasOwn(zh, 'quick.label'), false, 'the old separate label is gone')
  assert.equal(Object.hasOwn(en, 'quick.label'), false, 'the old separate label is gone')
  harness.dispose()
})

test('quick switch uses 暂停 / 继续 / 直通 with matching colours and no extra suffix', async () => {
  let remote = { ...baseState }
  const harness = createClientHarness((url, options) => {
    if (options && options.method === 'POST') {
      remote = { ...remote, enabled: JSON.parse(options.body).enabled }
    }
    return remote
  })
  const dict = harness.locales.peakvalley.zh
  const props = { sessionId: 'sess-copy', t: translateFrom(dict) }
  harness.mount('conversation.input.left', props)
  await flush()

  let tree = harness.render('conversation.input.left')
  let quick = find(tree, isQuickSwitch)
  let parts = quickParts(quick)
  assert.deepEqual(parts.map(part => part.text), ['暂停'])
  assert.equal(parts.length, 1, 'the visible button has just one short status word')
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.peak')
  assert.equal(quick.props['aria-checked'], true)
  assert.equal(quick.props['aria-label'], dict['quick.aria.peak'])
  assert.equal(quick.props.title, '峰时 · 已开启：峰时的新消息会在谷时自动继续')
  assert.match(parts[0].style.color, /state-warn-primary/)
  assert.match(quick.children[0].props.style.background, /state-warn-primary/)

  remote = { ...remote, phase: 'offpeak', next: { label: '09:00' } }
  await harness.tickPoll()
  tree = harness.render('conversation.input.left')
  quick = find(tree, isQuickSwitch)
  parts = quickParts(quick)
  assert.deepEqual(parts.map(part => part.text), ['继续'])
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.offpeak')
  assert.equal(quick.props['aria-checked'], true)
  assert.equal(quick.props['aria-label'], dict['quick.aria.offpeak'])
  assert.equal(quick.props.title, '谷时 · 已开启：峰时的新消息会在谷时自动继续')
  assert.match(parts[0].style.color, /state-success-primary/)
  assert.match(quick.children[0].props.style.background, /state-success-primary/)

  await quick.props.onClick()
  await flush()
  tree = harness.render('conversation.input.left')
  quick = find(tree, isQuickSwitch)
  parts = quickParts(quick)
  assert.deepEqual(parts.map(part => part.text), ['直通'])
  assert.equal(quick.props['aria-checked'], false)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.off')
  assert.equal(quick.props['aria-label'], dict['quick.aria.off'])
  assert.equal(quick.props.title, '谷时 · 已关闭：本会话不受峰谷影响')
  assert.match(parts[0].style.color, /label-secondary/)
  assert.match(quick.children[0].props.style.background, /label-tertiary/)
  harness.dispose()
})

test('quick switch and panel card share state so a click in either place updates both', async () => {
  let remoteEnabled = true
  const harness = createClientHarness((url, options) => {
    if (options && options.method === 'POST') {
      remoteEnabled = JSON.parse(options.body).enabled
    }
    return { ...baseState, enabled: remoteEnabled }
  })
  const props = { sessionId: 'sess-1', t: translate }
  harness.mount('conversation.session.panel.section', props)
  harness.mount('conversation.input.left', props)
  await flush()
  let trees = harness.renderAll()

  let quick = find(trees['conversation.input.left'], isQuickSwitch)
  let panel = find(trees['conversation.session.panel.section'], isPanelSwitch)
  assert.equal(quick.props['aria-checked'], true)
  assert.equal(panel.props['aria-checked'], true)

  await quick.props.onClick()
  await flush()
  trees = harness.renderAll()
  quick = find(trees['conversation.input.left'], isQuickSwitch)
  panel = find(trees['conversation.session.panel.section'], isPanelSwitch)
  assert.equal(quick.props['aria-checked'], false)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.off')
  assert.equal(panel.props['aria-checked'], false)
  assert.equal(JSON.parse(harness.calls.find(call => call.options?.method === 'POST').options.body).enabled, false)

  await panel.props.onClick()
  await flush()
  trees = harness.renderAll()
  quick = find(trees['conversation.input.left'], isQuickSwitch)
  panel = find(trees['conversation.session.panel.section'], isPanelSwitch)
  assert.equal(quick.props['aria-checked'], true)
  assert.equal(panel.props['aria-checked'], true)
  const posts = harness.calls.filter(call => call.options?.method === 'POST')
  assert.equal(posts.length, 2)
  assert.equal(JSON.parse(posts[1].options.body).enabled, true)
  harness.dispose()
})

test('both views share one 4 s poll per session and stay in sync with remote state', async () => {
  let remote = { ...baseState }
  const harness = createClientHarness(() => remote)
  const props = { sessionId: 'sess-2', t: translate }
  harness.mount('conversation.session.panel.section', props)
  harness.mount('conversation.input.left', props)
  await flush()
  assert.equal(harness.intervals.size, 1)
  assert.equal(Array.from(harness.intervals.values())[0].ms, 4000)
  assert.equal(harness.calls.filter(call => call.url.startsWith('peakvalley/state')).length, 1)

  remote = { ...remote, phase: 'offpeak', enabled: false, next: { label: '09:00' } }
  await harness.tickPoll()
  const trees = harness.renderAll()
  const quick = find(trees['conversation.input.left'], isQuickSwitch)
  const panel = find(trees['conversation.session.panel.section'], isPanelSwitch)
  assert.equal(quick.props['aria-checked'], false)
  assert.equal(quick.props['data-peakvalley-phase'], 'offpeak')
  assert.equal(panel.props['aria-checked'], false)
  assert.match(collectText(trees['conversation.session.panel.section']), /phase\.offpeak\.next/)
  assert.equal(harness.calls.filter(call => call.url.startsWith('peakvalley/state')).length, 2)

  harness.unmount('conversation.input.left')
  assert.equal(harness.intervals.size, 1)
  harness.unmount('conversation.session.panel.section')
  assert.equal(harness.intervals.size, 0)
  assert.equal(harness.clearedIntervals.length, 1)
  harness.dispose()
})

test('non-DeepSeek sessions show the quick switch as disabled/unaffected and do not toggle', async () => {
  const harness = createClientHarness(() => ({ ...baseState, deepseek: false }))
  const props = { sessionId: 'sess-other', t: translate }
  harness.mount('conversation.session.panel.section', props)
  harness.mount('conversation.input.left', props)
  await flush()
  const trees = harness.renderAll()
  const quick = find(trees['conversation.input.left'], isQuickSwitch)
  assert.equal(quick.props.disabled, true)
  assert.equal(quick.props['aria-label'], 'quick.aria.unaffected')
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.unaffected')
  assert.match(collectText(trees['conversation.input.left']), /quick\.state\.unaffected/)
  await quick.props.onClick()
  await flush()
  assert.equal(harness.calls.filter(call => call.options?.method === 'POST').length, 0)
  // The panel keeps its existing detail behavior and still shows the model scope hint.
  assert.match(collectText(trees['conversation.session.panel.section']), /scope\.other/)
  harness.dispose()
})

test('quick switch is disabled with a clear state when the plugin is turned off globally', async () => {
  const harness = createClientHarness(() => ({ ...baseState, pluginEnabled: false }))
  const props = { sessionId: 'sess-off', t: translate }
  harness.mount('conversation.input.left', props)
  await flush()
  const tree = harness.render('conversation.input.left')
  const quick = find(tree, isQuickSwitch)
  assert.equal(quick.props.disabled, true)
  assert.equal(quick.props['aria-label'], 'quick.aria.disabled')
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.disabled')
  await quick.props.onClick()
  await flush()
  assert.equal(harness.calls.filter(call => call.options?.method === 'POST').length, 0)
  harness.dispose()
})

test('toggle HTTP failure rolls back and shows visible failure; a retry click succeeds and clears it', async () => {
  let postCount = 0
  let remoteEnabled = true
  const harness = createClientHarness((url, options) => {
    if (options && options.method === 'POST') {
      postCount += 1
      if (postCount === 1) return httpError(500)
      remoteEnabled = JSON.parse(options.body).enabled
    }
    return { ...baseState, enabled: remoteEnabled }
  })
  const props = { sessionId: 'sess-fail', t: translate }
  harness.mount('conversation.session.panel.section', props)
  harness.mount('conversation.input.left', props)
  await flush()
  let trees = harness.renderAll()
  let quick = find(trees['conversation.input.left'], isQuickSwitch)
  let panel = find(trees['conversation.session.panel.section'], isPanelSwitch)
  assert.equal(quick.props['aria-checked'], true)

  await quick.props.onClick()
  await flush()
  trees = harness.renderAll()
  quick = find(trees['conversation.input.left'], isQuickSwitch)
  panel = find(trees['conversation.session.panel.section'], isPanelSwitch)
  assert.equal(quick.props['aria-checked'], true, 'optimistic toggle is rolled back')
  assert.equal(panel.props['aria-checked'], true, 'panel shares the rolled-back state')
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.toggleFailed')
  assert.equal(quick.props['data-peakvalley-error'], 'toggle')
  assert.equal(quick.props.disabled, false, 'quick switch stays clickable for retry')
  assert.match(collectText(trees['conversation.input.left']), /quick\.state\.toggleFailed/)
  assert.equal(quick.props.title, 'quick.toggleFailed: HTTP 500')
  assert.equal(quick.props['aria-label'], 'quick.aria.toggleFailed: HTTP 500')
  assert.match(quick.props.style.borderColor, /state-error-primary/)
  assert.match(collectText(trees['conversation.session.panel.section']), /quick\.toggleFailed/)
  const panelRetry = find(trees['conversation.session.panel.section'], node => node.type === 'button' && node.props.style?.font === 'inherit' && collectText(node).includes('state.retry'))
  assert.ok(panelRetry, 'panel shows its own retry action for the failed toggle')

  const before = harness.calls.length
  await quick.props.onClick()
  await flush()
  const retryPost = harness.calls.slice(before).find(call => call.options?.method === 'POST')
  assert.ok(retryPost, 'clicking the failed quick switch retries the toggle')
  assert.deepEqual(JSON.parse(retryPost.options.body), { session: 'sess-fail', enabled: false })

  trees = harness.renderAll()
  quick = find(trees['conversation.input.left'], isQuickSwitch)
  panel = find(trees['conversation.session.panel.section'], isPanelSwitch)
  assert.equal(quick.props['aria-checked'], false)
  assert.equal(panel.props['aria-checked'], false)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.off')
  assert.equal(quick.props['data-peakvalley-error'], undefined)
  assert.equal(quick.props.title, 'phase.peak · toggle.desc.off')
  assert.equal(quick.props['aria-label'], 'quick.aria.off')
  assert.equal(quick.props.style.borderColor, undefined)
  assert.match(collectText(trees['conversation.input.left']), /quick\.state\.off/)
  assert.doesNotMatch(collectText(trees['conversation.input.left']), /quick\.state\.toggleFailed/)
  harness.dispose()
})

test('network toggle failure is visible and the next successful poll clears the error', async () => {
  const harness = createClientHarness((url, options) => {
    if (options && options.method === 'POST') throw new Error('network down')
    return baseState
  })
  const props = { sessionId: 'sess-net', t: translate }
  harness.mount('conversation.input.left', props)
  await flush()
  let tree = harness.render('conversation.input.left')
  let quick = find(tree, isQuickSwitch)

  await quick.props.onClick()
  await flush()
  tree = harness.render('conversation.input.left')
  quick = find(tree, isQuickSwitch)
  assert.equal(quick.props['aria-checked'], true)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.toggleFailed')
  assert.equal(quick.props['data-peakvalley-error'], 'toggle')
  assert.equal(quick.props.title, 'quick.toggleFailed: network down')
  assert.equal(quick.props['aria-label'], 'quick.aria.toggleFailed: network down')
  assert.match(collectText(tree), /quick\.state\.toggleFailed/)

  await harness.tickPoll()
  tree = harness.render('conversation.input.left')
  quick = find(tree, isQuickSwitch)
  assert.equal(quick.props['aria-checked'], true)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.peak')
  assert.equal(quick.props['data-peakvalley-error'], undefined)
  assert.equal(quick.props.title, 'phase.peak · toggle.desc.on')
  assert.equal(quick.props['aria-label'], 'quick.aria.peak')
  assert.equal(quick.props.style.borderColor, undefined)
  assert.doesNotMatch(collectText(tree), /quick\.state\.toggleFailed/)
  harness.dispose()
})

test('poll failure with cached state shows compact retry feedback and clears after a retry click succeeds', async () => {
  let fail = false
  let remote = { ...baseState }
  const harness = createClientHarness(() => fail ? httpError(503) : remote)
  const props = { sessionId: 'sess-poll-old', t: translate }
  harness.mount('conversation.session.panel.section', props)
  harness.mount('conversation.input.left', props)
  await flush()
  let trees = harness.renderAll()
  let quick = find(trees['conversation.input.left'], isQuickSwitch)
  assert.equal(quick.props['aria-checked'], true)

  fail = true
  await harness.tickPoll()
  trees = harness.renderAll()
  quick = find(trees['conversation.input.left'], isQuickSwitch)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.retry')
  assert.equal(quick.props['data-peakvalley-error'], 'poll')
  assert.equal(quick.props.disabled, false)
  assert.equal(quick.props['aria-checked'], true, 'keeps the last known switch value')
  assert.equal(quick.props.title, 'state.error: HTTP 503')
  assert.equal(quick.props['aria-label'], 'quick.aria.retry: HTTP 503')
  assert.equal(quick.props['aria-busy'], undefined)
  assert.match(quick.props.style.borderColor, /state-error-primary/)
  assert.match(collectText(trees['conversation.input.left']), /quick\.state\.retry/)
  assert.match(collectText(trees['conversation.session.panel.section']), /state\.error/)

  fail = false
  remote = { ...remote, enabled: false, phase: 'offpeak', next: { label: '09:00' } }
  const before = harness.calls.length
  await quick.props.onClick()
  await flush()
  const requests = harness.calls.slice(before)
  assert.equal(requests.length, 1, 'retry refreshes state rather than toggling')
  assert.match(requests[0].url, /^peakvalley\/state\?session=/)
  assert.equal(harness.calls.filter(call => call.options?.method === 'POST').length, 0)

  trees = harness.renderAll()
  quick = find(trees['conversation.input.left'], isQuickSwitch)
  assert.equal(quick.props['aria-checked'], false)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.off')
  assert.equal(quick.props['data-peakvalley-error'], undefined)
  assert.equal(quick.props.title, 'phase.offpeak · toggle.desc.off')
  assert.equal(quick.props['aria-label'], 'quick.aria.off')
  assert.equal(quick.props.style.borderColor, undefined)
  assert.doesNotMatch(collectText(trees['conversation.input.left']), /quick\.state\.retry/)
  harness.dispose()
})

test('initial poll failure without state shows retry feedback on the quick switch and retries the GET', async () => {
  let fail = true
  const harness = createClientHarness(() => fail ? httpError(502) : baseState)
  const props = { sessionId: 'sess-poll-new', t: translate }
  harness.mount('conversation.input.left', props)
  await flush()
  let tree = harness.render('conversation.input.left')
  let quick = find(tree, isQuickSwitch)
  assert.equal(quick.props['aria-checked'], false)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.error')
  assert.equal(quick.props['data-peakvalley-error'], 'poll')
  assert.equal(quick.props.disabled, false)
  assert.equal(quick.props.title, 'state.error: HTTP 502')
  assert.equal(quick.props['aria-label'], 'quick.aria.error: HTTP 502')
  assert.match(quick.props.style.borderColor, /state-error-primary/)
  assert.match(collectText(tree), /quick\.state\.error/)

  await quick.props.onClick()
  await flush()
  tree = harness.render('conversation.input.left')
  quick = find(tree, isQuickSwitch)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.error')
  assert.equal(quick.props['data-peakvalley-error'], 'poll')
  assert.equal(harness.calls.filter(call => call.url.startsWith('peakvalley/state')).length, 2)
  assert.equal(harness.calls.filter(call => call.options?.method === 'POST').length, 0)

  fail = false
  await quick.props.onClick()
  await flush()
  tree = harness.render('conversation.input.left')
  quick = find(tree, isQuickSwitch)
  assert.equal(quick.props['aria-checked'], true)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.peak')
  assert.equal(quick.props['data-peakvalley-error'], undefined)
  assert.equal(quick.props.disabled, false)
  assert.equal(quick.props.title, 'phase.peak · toggle.desc.on')
  assert.equal(quick.props['aria-label'], 'quick.aria.peak')
  assert.equal(quick.props.style.borderColor, undefined)
  assert.equal(harness.calls.filter(call => call.url.startsWith('peakvalley/state')).length, 3)
  assert.equal(harness.calls.filter(call => call.options?.method === 'POST').length, 0)
  harness.dispose()
})
test('quick switch visibly shows paused state while a turn is held; clicking releases it immediately', async () => {
  let remote = { ...baseState, held: true, heldCount: 2, next: { label: '12:00' } }
  const harness = createClientHarness((url, options) => {
    if (options && options.method === 'POST') {
      const body = JSON.parse(options.body)
      if (body.enabled === false) {
        remote = { ...baseState, enabled: false, held: false, heldCount: 0, next: { label: '09:00' } }
      }
    }
    return remote
  })
  const props = { sessionId: 'sess-held', t: translate }
  harness.mount('conversation.session.panel.section', props)
  harness.mount('conversation.input.left', props)
  await flush()
  let trees = harness.renderAll()
  let quick = find(trees['conversation.input.left'], isQuickSwitch)
  assert.equal(quick.props['aria-checked'], true)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.paused')
  assert.equal(quick.props['data-peakvalley-held'], 'true')
  assert.equal(quick.props.disabled, false, 'a paused quick switch stays clickable to release immediately')
  assert.equal(quick.props.title, 'quick.title.paused:{"count":2,"when":"12:00"}')
  assert.equal(quick.props['aria-label'], 'quick.aria.paused:{"when":"12:00"}')
  assert.match(quick.props.style.borderColor, /state-warn-primary/)
  assert.match(collectText(trees['conversation.input.left']), /quick\.state\.paused/)
  assert.match(collectText(trees['conversation.session.panel.section']), /held\.count:\{"count":2\}/)
  assert.match(collectText(trees['conversation.session.panel.section']), /held\.auto:\{"when":"12:00"\}/)

  const before = harness.calls.length
  await quick.props.onClick()
  await flush()
  const post = harness.calls.slice(before).find(call => call.options && call.options.method === 'POST')
  assert.ok(post, 'clicking the paused quick switch turns the session switch off')
  assert.deepEqual(JSON.parse(post.options.body), { session: 'sess-held', enabled: false })

  trees = harness.renderAll()
  quick = find(trees['conversation.input.left'], isQuickSwitch)
  assert.equal(quick.props['aria-checked'], false)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.off')
  assert.equal(quick.props['data-peakvalley-held'], undefined)
  assert.equal(quick.props.title, 'phase.peak · toggle.desc.off')
  assert.equal(quick.props['aria-label'], 'quick.aria.off')
  assert.equal(quick.props.style.borderColor, undefined)
  assert.doesNotMatch(collectText(trees['conversation.input.left']), /quick\.state\.paused/)
  harness.dispose()
})

test('paused quick switch uses the no-time copy when the state has no next boundary label', async () => {
  let remote = { ...baseState, held: true, heldCount: 1, next: null }
  const harness = createClientHarness((url, options) => {
    if (options && options.method === 'POST') {
      remote = { ...baseState, enabled: false, held: false, next: null }
    }
    return remote
  })
  const props = { sessionId: 'sess-held-notime', t: translate }
  harness.mount('conversation.input.left', props)
  await flush()
  let tree = harness.render('conversation.input.left')
  let quick = find(tree, isQuickSwitch)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.paused')
  assert.equal(quick.props.title, 'quick.title.pausedNoTime:{"count":1}')
  assert.equal(quick.props['aria-label'], 'quick.aria.pausedNoTime')

  await quick.props.onClick()
  await flush()
  tree = harness.render('conversation.input.left')
  quick = find(tree, isQuickSwitch)
  assert.equal(quick.props['data-peakvalley-status'], 'quick.state.off')
  harness.dispose()
})
