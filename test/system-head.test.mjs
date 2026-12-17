import test from 'node:test'
import assert from 'node:assert/strict'
import { createSystemHeadTracker } from '../lib/system-head.js'

test('system-head tracker reads session.surface.systemNodes', () => {
  const tracker = createSystemHeadTracker()
  assert.equal(tracker.has({ id: 's1', surface: { systemNodes: [] } }), false)
  assert.equal(tracker.has({ id: 's1', surface: { systemNodes: [{ type: 'system/message' }] } }), true)
  assert.equal(tracker.seen.has('s1'), true)
  // latched: even if the projection becomes unreadable later, the answer stays positive
  const broken = { id: 's1' }
  Object.defineProperty(broken, 'surface', { get() { throw new Error('gone') } })
  assert.equal(tracker.has(broken), true)
})

test('system-head tracker latches on session/event system/message', () => {
  const tracker = createSystemHeadTracker()
  const session = { id: 's2', surface: { systemNodes: [] } }
  assert.equal(tracker.has(session), false)
  assert.equal(tracker.note(session, { type: 'user/message' }), false)
  assert.equal(tracker.has(session), false)
  assert.equal(tracker.note(session, { type: 'system/message' }), true)
  assert.equal(tracker.has(session), true)
})

test('system-head tracker tolerates malformed sessions and events', () => {
  const tracker = createSystemHeadTracker()
  assert.equal(tracker.has(null), false)
  assert.equal(tracker.has({}), false)
  assert.equal(tracker.has({ id: 'x', surface: { systemNodes: null } }), false)
  assert.equal(tracker.note(null, { type: 'system/message' }), false)
  assert.equal(tracker.note({ id: '' }, { type: 'system/message' }), false)
  assert.equal(tracker.seen.size, 0)
})
