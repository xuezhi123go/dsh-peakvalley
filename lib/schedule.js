/**
 * Pure time logic for DeepSeek peak / off-peak scheduling.
 *
 * Official DeepSeek API pricing states (as of 2026-12):
 *   - Peak hours: 09:00–12:00 and 14:00–18:00 Beijing time (UTC+8),
 *     Monday to Friday, excluding Chinese statutory holidays.
 *   - All other hours — including weekends and statutory holidays all day —
 *     are off-peak; off-peak rates are half of peak rates.
 *
 * Everything in this file is a pure function of (schedule, epoch milliseconds),
 * which makes the boundary maths unit-testable without a running harness.
 */

import { builtinHolidaySet } from './holidays.js'

export const DEFAULT_TIMEZONE = 'Asia/Shanghai'
export const DEFAULT_PEAK_DAYS = [1, 2, 3, 4, 5]
export const DEFAULT_WINDOWS = [
  { start: '09:00', end: '12:00' },
  { start: '14:00', end: '18:00' },
]

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Parse "HH:mm" (or "H:mm") into minutes since midnight. "24:00" is accepted
 * as end-of-day. Returns null for anything else.
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseHM(value) {
  if (typeof value !== 'string') return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (min > 59) return null
  if (h === 24 && min === 0) return 1440
  if (h < 0 || h > 23) return null
  return h * 60 + min
}

/** Format minutes since midnight as "HH:mm". */
export function formatHM(minutes) {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 24) return '24:00'
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function isValidTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0)
    return true
  } catch {
    return false
  }
}

function isValidDateText(value) {
  if (typeof value !== 'string') return false
  const m = DATE_RE.exec(value)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

/**
 * Build a normalized schedule from plugin configuration.
 * @param {object} [raw]
 */
export function createSchedule(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {}

  const timezone = typeof source.timezone === 'string' && isValidTimeZone(source.timezone)
    ? source.timezone
    : DEFAULT_TIMEZONE

  const rawDays = Array.isArray(source.peakDays) ? source.peakDays : DEFAULT_PEAK_DAYS
  const peakDays = new Set()
  for (const day of rawDays) {
    const n = Number(day)
    if (Number.isInteger(n) && n >= 1 && n <= 7) peakDays.add(n)
  }

  const rawWindows = Array.isArray(source.peakWindows) ? source.peakWindows : DEFAULT_WINDOWS
  const windows = []
  for (const item of rawWindows) {
    if (!item || typeof item !== 'object') continue
    const startMin = parseHM(item.start)
    const endMin = parseHM(item.end)
    if (startMin === null || endMin === null || endMin <= startMin) continue
    windows.push({
      start: formatHM(startMin),
      end: formatHM(endMin),
      startMin,
      endMin,
    })
  }
  windows.sort((a, b) => a.startMin - b.startMin)

  const holidays = new Set()
  if (source.builtinHolidays !== false) {
    for (const date of builtinHolidaySet()) holidays.add(date)
  }
  if (Array.isArray(source.holidayDates)) {
    for (const date of source.holidayDates) {
      if (isValidDateText(date)) holidays.add(date)
    }
  }

  return {
    timezone,
    peakDays,
    windows,
    holidaysEnabled: source.holidaysEnabled !== false,
    holidays,
  }
}

const dtfCache = new Map()
function formatterFor(tz) {
  let f = dtfCache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    })
    dtfCache.set(tz, f)
  }
  return f
}

function zonedFields(tz, ms) {
  const parts = formatterFor(tz).formatToParts(new Date(ms))
  const map = {}
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value
  }
  const index = WEEKDAY_NAMES.indexOf(map.weekday)
  const weekday = index === 0 ? 7 : index // ISO: Mon=1 … Sat=6, Sun=7
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
    weekday,
  }
}

/**
 * Wall-clock fields of `ms` in the schedule's timezone.
 * @returns {{date: string, time: string, minutes: number, weekday: number}}
 */
export function localParts(schedule, ms) {
  const f = zonedFields(schedule.timezone, ms)
  const date = `${String(f.year).padStart(4, '0')}-${String(f.month).padStart(2, '0')}-${String(f.day).padStart(2, '0')}`
  const minutes = f.hour * 60 + f.minute
  return {
    date,
    time: formatHM(minutes),
    minutes,
    weekday: f.weekday,
  }
}

function tzOffsetMs(tz, ms) {
  const f = zonedFields(tz, ms)
  const asUtc = Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second)
  return asUtc - Math.floor(ms / 1000) * 1000
}

/**
 * Epoch milliseconds of a local wall-clock time in the schedule's timezone.
 * @param {object} schedule
 * @param {string} dateText "YYYY-MM-DD" (local calendar date)
 * @param {number} minutes minutes since local midnight (may be 1440)
 */
export function localToEpoch(schedule, dateText, minutes) {
  const tz = schedule.timezone
  const [y, m, d] = dateText.split('-').map(Number)
  const h = Math.floor(minutes / 60)
  const min = minutes % 60
  const guess = Date.UTC(y, m - 1, d, h, min, 0)
  const first = tzOffsetMs(tz, guess)
  let t = guess - first
  const second = tzOffsetMs(tz, t)
  if (second !== first) t = guess - second
  return t
}

function shiftDate(dateText, days) {
  const [y, m, d] = dateText.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

function isoWeekdayOf(dateText) {
  const [y, m, d] = dateText.split('-').map(Number)
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay() // 0=Sun
  return wd === 0 ? 7 : wd
}

/**
 * Evaluate the phase at `nowMs`.
 *
 * @returns {{
 *   peak: boolean,
 *   reason: 'peak-window' | 'holiday' | 'non-peak-day' | 'outside-window',
 *   window: {start: string, end: string, startMin: number, endMin: number} | null,
 *   date: string, time: string, minutes: number, weekday: number
 * }}
 */
export function phaseAt(schedule, nowMs) {
  const local = localParts(schedule, nowMs)
  const base = {
    peak: false,
    reason: 'outside-window',
    window: null,
    ...local,
  }
  if (!schedule.peakDays.has(local.weekday)) {
    return { ...base, reason: 'non-peak-day' }
  }
  if (schedule.holidaysEnabled && schedule.holidays.has(local.date)) {
    return { ...base, reason: 'holiday' }
  }
  for (const w of schedule.windows) {
    if (local.minutes >= w.startMin && local.minutes < w.endMin) {
      return { ...base, peak: true, reason: 'peak-window', window: w }
    }
  }
  return base
}

/**
 * The next instant at which the phase flips. Searches up to 15 days ahead so
 * long holiday stretches (e.g. Spring Festival) are bridged.
 *
 * @returns {{ at: number, to: 'peak' | 'offpeak' } | null}
 */
export function nextBoundary(schedule, nowMs) {
  const nowPhase = phaseAt(schedule, nowMs)
  if (nowPhase.peak && nowPhase.window) {
    return { at: localToEpoch(schedule, nowPhase.date, nowPhase.window.endMin), to: 'offpeak' }
  }
  for (let offset = 0; offset <= 15; offset++) {
    const date = shiftDate(nowPhase.date, offset)
    const weekday = isoWeekdayOf(date)
    if (!schedule.peakDays.has(weekday)) continue
    if (schedule.holidaysEnabled && schedule.holidays.has(date)) continue
    for (const w of schedule.windows) {
      const at = localToEpoch(schedule, date, w.startMin)
      if (at > nowMs) return { at, to: 'peak' }
    }
  }
  return null
}

/** "09:00–12:00" style label for a window object. */
export function windowLabel(window) {
  return `${window.start}–${window.end}`
}

/**
 * Human label for an instant relative to now: "HH:mm" when it falls on the
 * same local calendar day, otherwise "MM-DD HH:mm".
 */
export function formatMoment(schedule, atMs, nowMs) {
  const at = localParts(schedule, atMs)
  const now = localParts(schedule, nowMs)
  return at.date === now.date ? at.time : `${at.date.slice(5)} ${at.time}`
}