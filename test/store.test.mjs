import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore, defaultStatePath, resolveDshHome } from '../lib/store.js'

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peakvalley-store-'))
  return path.join(dir, 'nested', 'state.json')
}

test('defaults: unknown sessions read the default switch without touching disk', () => {
  const file = tmpFile()
  const store = createStore({ filePath: file, defaultEnabled: true })
  assert.equal(store.isEnabled('a'), true)
  assert.deepEqual(store.entries(), [])
  assert.equal(fs.existsSync(file), false)
})

test('toggling persists across instances and toggling back removes the record', () => {
  const file = tmpFile()
  const s1 = createStore({ filePath: file, defaultEnabled: true })
  assert.equal(s1.setEnabled('sess-1', false), false)
  assert.equal(fs.existsSync(file), true)
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(onDisk.version, 1)
  assert.deepEqual(onDisk.sessions, { 'sess-1': false })

  // a fresh instance (DSH restart) sees the saved switch
  const s2 = createStore({ filePath: file, defaultEnabled: true })
  assert.equal(s2.isEnabled('sess-1'), false)
  assert.equal(s2.isEnabled('sess-2'), true)

  // toggling back to the default drops the record
  s2.setEnabled('sess-1', true)
  assert.equal(s2.isEnabled('sess-1'), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sessions, {})
})

test('defaultEnabled=false stores explicit ON records', () => {
  const file = tmpFile()
  const s1 = createStore({ filePath: file, defaultEnabled: false })
  assert.equal(s1.isEnabled('a'), false)
  s1.setEnabled('a', true)
  const s2 = createStore({ filePath: file, defaultEnabled: false })
  assert.equal(s2.isEnabled('a'), true)
  assert.equal(s2.isEnabled('b'), false)
  s2.setEnabled('a', false)
  assert.deepEqual(s2.entries(), [])
})

test('corrupt state file is tolerated and reported', () => {
  const file = tmpFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{ this is not json', 'utf8')
  const logs = []
  const store = createStore({ filePath: file, defaultEnabled: true, log: m => logs.push(m) })
  assert.equal(store.isEnabled('x'), true)
  assert.equal(logs.length, 1)
  // writing after corruption repairs the file
  store.setEnabled('x', false)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sessions, { x: false })
})

test('legacy object records are accepted', () => {
  const file = tmpFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ sessions: { a: { enabled: false }, b: { enabled: true }, c: 'junk' } }), 'utf8')
  const store = createStore({ filePath: file, defaultEnabled: true })
  assert.equal(store.isEnabled('a'), false)
  assert.equal(store.isEnabled('b'), true)
  assert.equal(store.isEnabled('c'), true)
})

test('home resolution honours DSH_HOME', () => {
  assert.equal(resolveDshHome({ DSH_HOME: '/custom/home' }), '/custom/home')
  assert.equal(resolveDshHome({ DSH_HOME: '  ' }), path.join(os.homedir(), '.dsh'))
  assert.equal(resolveDshHome({}), path.join(os.homedir(), '.dsh'))
  assert.equal(defaultStatePath({ DSH_HOME: '/custom/home' }), path.join('/custom/home', 'storages', 'peakvalley', 'state.json'))
})
test('parked markers survive restarts and clear cleanly', () => {
  const file = tmpFile()
  const s1 = createStore({ filePath: file, defaultEnabled: true })
  s1.markParked('sess-a')
  s1.markParked('sess-b')
  s1.markParked('sess-a') // idempotent
  assert.deepEqual(s1.parkedSessions().sort(), ['sess-a', 'sess-b'])
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(disk.sessions, {})
  assert.deepEqual(disk.parked, ['sess-a', 'sess-b'])

  const s2 = createStore({ filePath: file, defaultEnabled: true })
  assert.equal(s2.isParked('sess-a'), true)
  assert.equal(s2.isParked('missing'), false)
  s2.clearParked('sess-a')
  assert.deepEqual(s2.parkedSessions(), ['sess-b'])
  const s3 = createStore({ filePath: file, defaultEnabled: true })
  assert.deepEqual(s3.parkedSessions(), ['sess-b'])
  s3.clearParked('sess-b')
  const disk2 = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal('parked' in disk2, false)
})
