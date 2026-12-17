import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const clientSource = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')

function createClientHarness(respond) {
  let definition
  const calls = []
  const sandbox = {
    window: { __ModuleLoader__: { load(d) { definition = d } } },
    encodeURIComponent,
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    console,
    fetch: async (url, options) => {
      calls.push({ url, options })
      const body = respond(url, options)
      return { ok: true, status: 200, json: async () => body }
    },
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' })
  assert.ok(definition && typeof definition.factory === 'function')

  // Minimal hooks runtime: cells persist across renders, effects run after each render.
  const hookCells = new Map()
  let hookIndex = 0
  let pendingEffects = []
  let cleanups = []
  const React = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
    useState(initial) {
      const i = hookIndex++
      if (!hookCells.has(i)) hookCells.set(i, typeof initial === 'function' ? initial() : initial)
      const set = value => {
        const prev = hookCells.get(i)
        hookCells.set(i, typeof value === 'function' ? value(prev) : value)
      }
      return [hookCells.get(i), set]
    },
    useRef(initial) {
      const i = hookIndex++
      if (!hookCells.has(i)) hookCells.set(i, { current: initial })
      return hookCells.get(i)
    },
    useCallback(fn) { hookIndex++; return fn },
    useEffect(fn) { hookIndex++; pendingEffects.push(fn) },
  }
  const plugin = definition.factory(id => {
    if (id === 'react') return React
    throw new Error(`unexpected require: ${id}`)
  })
  let Component
  const ctx = {
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    locale: { register: () => () => {}, bind: () => key => key },
    slots: {
      inject(_name, cb) { cb() },
      register(_meta, component) { Component = component; return () => {} },
    },
  }
  plugin.apply(ctx)

  function render(props) {
    hookIndex = 0
    pendingEffects = []
    const tree = Component(props)
    const effects = pendingEffects
    pendingEffects = []
    for (const fn of effects) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    }
    return tree
  }
  function dispose() {
    for (const cleanup of cleanups.splice(0)) cleanup()
  }
  return { calls, render, dispose }
}

function find(node, predicate) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, predicate)
      if (found) return found
    }
    return null
  }
  if (predicate(node)) return node
  for (const child of node.children ?? []) {
    const found = find(child, predicate)
    if (found) return found
  }
  return null
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
}

test('client uses document-relative state and toggle endpoints (works under a reverse-proxy mount)', async () => {
  const state = { ok: true, pluginEnabled: true, enabled: true, phase: 'peak', held: false, heldCount: 0, deepseek: true, window: { start: '09:00', end: '12:00' }, next: { label: '12:00' } }
  const harness = createClientHarness((url, options) => {
    if (options && options.method === 'POST') return { ...state, enabled: false }
    return state
  })
  const props = { sessionId: 'sess/1', t: (key, vars) => vars ? `${key}:${JSON.stringify(vars)}` : key }

  harness.render(props)
  await flush()
  const tree = harness.render(props)
  await flush()

  assert.equal(harness.calls[0].url, 'peakvalley/state?session=sess%2F1')
  assert.equal(harness.calls[0].url.startsWith('/'), false)
  assert.equal(/(?:https?:)?\/\//.test(harness.calls[0].url), false)
  // relative URLs keep the document's mount prefix instead of escaping to origin root
  assert.equal(new URL(harness.calls[0].url, 'https://gateway.example/proxy/dsh/').pathname, '/proxy/dsh/peakvalley/state')

  const toggle = find(tree, node => node.type === 'button' && node.props.role === 'switch')
  assert.ok(toggle, 'toggle switch should render after state loads')
  await toggle.props.onClick()
  await flush()
  const post = harness.calls.find(call => call.options && call.options.method === 'POST')
  assert.ok(post, 'toggle should POST to the relative endpoint')
  assert.equal(post.url, 'peakvalley/toggle')
  assert.equal(post.url.startsWith('/'), false)
  assert.equal(new URL(post.url, 'https://gateway.example/proxy/dsh/').pathname, '/proxy/dsh/peakvalley/toggle')
  assert.equal(JSON.parse(post.options.body).session, 'sess/1')
  harness.dispose()
})
