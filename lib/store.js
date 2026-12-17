/**
 * Per-session switch persistence.
 *
 * Only non-default values are stored: a session whose switch was never touched
 * (or was toggled back to the default) has no record and reads
 * `defaultEnabled`. The file lives under the DSH home so it survives DSH
 * restarts:  $DSH_HOME/storages/peakvalley/state.json  (~/.dsh by default)
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const STATE_VERSION = 1

/** Resolve the DSH home directory the same way DSH itself does. */
export function resolveDshHome(env = process.env) {
  const value = env && typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return value !== '' ? value : path.join(os.homedir(), '.dsh')
}

/** Default on-disk state file path. */
export function defaultStatePath(env = process.env) {
  return path.join(resolveDshHome(env), 'storages', 'peakvalley', 'state.json')
}

function coerceEnabled(value) {
  if (typeof value === 'boolean') return value
  if (value && typeof value === 'object' && typeof value.enabled === 'boolean') return value.enabled
  return undefined
}

/**
 * @param {object} [options]
 * @param {string} [options.filePath]
 * @param {boolean} [options.defaultEnabled]
 * @param {(message: string) => void} [options.log]
 */
export function createStore(options = {}) {
  const filePath = options.filePath || defaultStatePath()
  const defaultEnabled = options.defaultEnabled !== false
  const log = typeof options.log === 'function' ? options.log : () => {}

  /** @type {Map<string, boolean>} */
  const records = new Map()
  /** Session ids that had a parked turn when the process last persisted state. */
  const parked = new Set()
  let loaded = false
  let lastError = null

  function load() {
    loaded = true
    records.clear()
    parked.clear()
    let text
    try {
      text = fs.readFileSync(filePath, 'utf8')
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        lastError = String(error)
        log(`[peakvalley] cannot read state file ${filePath}: ${String(error)}`)
      }
      return
    }
    try {
      const parsed = JSON.parse(text)
      const sessions = parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object'
        ? parsed.sessions
        : {}
      for (const [sessionId, raw] of Object.entries(sessions)) {
        const enabled = coerceEnabled(raw)
        if (typeof enabled === 'boolean' && enabled !== defaultEnabled) {
          records.set(String(sessionId), enabled)
        }
      }
      const parkedRaw = parsed && typeof parsed === 'object' ? parsed.parked : undefined
      if (Array.isArray(parkedRaw)) {
        for (const id of parkedRaw) {
          if (typeof id === 'string' && id !== '') parked.add(id)
        }
      }
    } catch (error) {
      lastError = String(error)
      log(`[peakvalley] state file ${filePath} is corrupt, starting with defaults: ${String(error)}`)
    }
  }

  function ensureLoaded() {
    if (!loaded) load()
  }

  function persist() {
    const payload = {
      version: STATE_VERSION,
      sessions: Object.fromEntries([...records.entries()].sort(([a], [b]) => a.localeCompare(b))),
      ...(parked.size > 0 ? { parked: [...parked].sort() } : {}),
    }
    const tmp = `${filePath}.${process.pid}.tmp`
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
      fs.renameSync(tmp, filePath)
    } catch (error) {
      lastError = String(error)
      log(`[peakvalley] cannot write state file ${filePath}: ${String(error)}`)
      try { fs.rmSync(tmp, { force: true }) } catch { /* best effort */ }
    }
  }

  return {
    get filePath() { return filePath },
    get defaultEnabled() { return defaultEnabled },
    get lastError() { return lastError },

    /** Effective switch for a session (unknown sessions use the default). */
    isEnabled(sessionId) {
      ensureLoaded()
      const key = String(sessionId)
      const stored = records.get(key)
      return stored === undefined ? defaultEnabled : stored
    },

    /**
     * Set a session's switch. Returns the effective value. Toggling back to the
     * default removes the record to keep the file small.
     */
    setEnabled(sessionId, enabled) {
      ensureLoaded()
      const key = String(sessionId)
      const value = enabled === true
      if (value === defaultEnabled) records.delete(key)
      else records.set(key, value)
      persist()
      return value
    },

    /** Drop an explicit record (session deleted or reset). */
    forget(sessionId) {
      ensureLoaded()
      if (records.delete(String(sessionId))) persist()
    },

    /** Remember that a session had a turn parked at pre-step (survives restart). */
    markParked(sessionId) {
      ensureLoaded()
      const key = String(sessionId)
      if (key === '' || parked.has(key)) return
      parked.add(key)
      persist()
    },

    /** Forget the parked marker for a session. */
    clearParked(sessionId) {
      ensureLoaded()
      if (parked.delete(String(sessionId))) persist()
    },

    /** Whether a session is still marked as parked. */
    isParked(sessionId) {
      ensureLoaded()
      return parked.has(String(sessionId))
    },

    /** Session ids currently marked as parked (for startup recovery). */
    parkedSessions() {
      ensureLoaded()
      return [...parked]
    },

    /** Snapshot of explicit (non-default) records. */
    entries() {
      ensureLoaded()
      return [...records.entries()]
    },

    /** Re-read from disk (tests / external edits). */
    reload() {
      loaded = false
      ensureLoaded()
    },
  }
}