/**
 * Tracks whether a session already has a protected `system/message` surface
 * head, which is required before notices can be appended live to its log.
 *
 * Uses the supported `session.surface.systemNodes` projection and latches a
 * positive answer from `session/event` (`system/message`) per session id.
 * Kept dependency-free so unit tests can exercise it with fake sessions.
 */
export function createSystemHeadTracker() {
  const seen = new Set()

  const sessionKeyOf = session => {
    try { return typeof session?.id === 'string' ? session.id : String(session?.id ?? '') } catch { return '' }
  }

  const note = (session, event) => {
    if (!event || event.type !== 'system/message') return false
    const key = sessionKeyOf(session)
    if (!key) return false
    seen.add(key)
    return true
  }

  const has = session => {
    const key = sessionKeyOf(session)
    if (key && seen.has(key)) return true
    try {
      const systemNodes = session?.surface?.systemNodes
      if (Array.isArray(systemNodes) && systemNodes.length > 0) {
        if (key) seen.add(key)
        return true
      }
    } catch { /* treat as not appendable */ }
    return false
  }

  return { note, has, seen }
}