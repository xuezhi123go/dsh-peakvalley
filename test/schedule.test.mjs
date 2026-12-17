import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createSchedule,
  formatHM,
  formatMoment,
  localParts,
  nextBoundary,
  parseHM,
  phaseAt,
  windowLabel,
} from '../lib/schedule.js'

/** Epoch ms of a Beijing wall-clock time (UTC+8, no DST). */
function cst(y, mo, d, h = 0, mi = 0, s = 0) {
  return Date.UTC(y, mo - 1, d, h - 8, mi, s)
}

const official = createSchedule({})

test('parseHM / formatHM round trip', () => {
  assert.equal(parseHM('09:00'), 540)
  assert.equal(parseHM('9:05'), 545)
  assert.equal(parseHM('24:00'), 1440)
  assert.equal(parseHM('24:01'), null)
  assert.equal(parseHM('25:00'), null)
  assert.equal(parseHM('09:60'), null)
  assert.equal(parseHM('nope'), null)
  assert.equal(formatHM(540), '09:00')
  assert.equal(formatHM(1440), '24:00')
})

test('official schedule: 2026-12-17 (Thursday) phase boundaries', () => {
  // before the morning window
  assert.equal(phaseAt(official, cst(2026, 12, 17, 8, 59, 59)).peak, false)
  assert.equal(phaseAt(official, cst(2026, 12, 17, 8, 59, 59)).reason, 'outside-window')
  // morning window [09:00, 12:00)
  const nine = phaseAt(official, cst(2026, 12, 17, 9, 0, 0))
  assert.equal(nine.peak, true)
  assert.equal(nine.reason, 'peak-window')
  assert.equal(windowLabel(nine.window), '09:00–12:00')
  assert.equal(phaseAt(official, cst(2026, 12, 17, 11, 59, 59)).peak, true)
  assert.equal(phaseAt(official, cst(2026, 12, 17, 12, 0, 0)).peak, false)
  // afternoon window [14:00, 18:00)
  assert.equal(phaseAt(official, cst(2026, 12, 17, 13, 59, 59)).peak, false)
  assert.equal(phaseAt(official, cst(2026, 12, 17, 14, 0, 0)).peak, true)
  assert.equal(phaseAt(official, cst(2026, 12, 17, 17, 59, 59)).peak, true)
  const six = phaseAt(official, cst(2026, 12, 17, 18, 0, 0))
  assert.equal(six.peak, false)
  assert.equal(six.reason, 'outside-window')
})

test('weekends are off-peak all day', () => {
  const sat = phaseAt(official, cst(2026, 12, 19, 10, 0, 0))
  assert.equal(sat.peak, false)
  assert.equal(sat.reason, 'non-peak-day')
  assert.equal(sat.weekday, 6)
  const sun = phaseAt(official, cst(2026, 12, 20, 15, 0, 0))
  assert.equal(sun.peak, false)
  assert.equal(sun.weekday, 7)
})

test('statutory holidays are off-peak all day, including long stretches', () => {
  // 2027-01-01 Friday (元旦)
  const newYear = phaseAt(official, cst(2027, 1, 1, 10, 0, 0))
  assert.equal(newYear.peak, false)
  assert.equal(newYear.reason, 'holiday')
  // 2026-10-01 Thursday (国庆)
  assert.equal(phaseAt(official, cst(2026, 10, 1, 15, 0, 0)).reason, 'holiday')
  // 2026-02-23 Monday — last day of Spring Festival
  assert.equal(phaseAt(official, cst(2026, 2, 23, 10, 0, 0)).reason, 'holiday')
  // 2026-02-24 Tuesday — back to a normal peak day
  assert.equal(phaseAt(official, cst(2026, 2, 24, 10, 0, 0)).peak, true)
})

test('holidays can be disabled or extended', () => {
  const noHoliday = createSchedule({ holidaysEnabled: false })
  assert.equal(phaseAt(noHoliday, cst(2027, 1, 1, 10, 0, 0)).peak, true)

  const custom = createSchedule({ builtinHolidays: false, holidayDates: ['2026-12-17', 'bad-date'] })
  assert.equal(phaseAt(custom, cst(2026, 12, 17, 10, 0, 0)).reason, 'holiday')
  assert.equal(phaseAt(custom, cst(2026, 12, 18, 10, 0, 0)).peak, true)
  assert.equal(phaseAt(official, cst(2026, 12, 17, 10, 0, 0)).peak, true) // unchanged
})

test('nextBoundary: within a day', () => {
  const at = ms => {
    const b = nextBoundary(official, ms)
    return { at: b.at, to: b.to }
  }
  assert.deepEqual(at(cst(2026, 12, 17, 8, 0, 0)), { at: cst(2026, 12, 17, 9, 0, 0), to: 'peak' })
  assert.deepEqual(at(cst(2026, 12, 17, 10, 0, 0)), { at: cst(2026, 12, 17, 12, 0, 0), to: 'offpeak' })
  assert.deepEqual(at(cst(2026, 12, 17, 12, 30, 0)), { at: cst(2026, 12, 17, 14, 0, 0), to: 'peak' })
  assert.deepEqual(at(cst(2026, 12, 17, 15, 0, 0)), { at: cst(2026, 12, 17, 18, 0, 0), to: 'offpeak' })
  assert.deepEqual(at(cst(2026, 12, 17, 18, 0, 0)), { at: cst(2026, 12, 18, 9, 0, 0), to: 'peak' })
})

test('nextBoundary: skips weekends and holidays', () => {
  // Friday evening → Monday morning
  assert.deepEqual(nextBoundary(official, cst(2026, 12, 18, 18, 30, 0)).at, cst(2026, 12, 21, 9, 0, 0))
  // Night before 国庆 (10/1–10/7) → 10/8 09:00
  assert.deepEqual(nextBoundary(official, cst(2026, 9, 30, 19, 0, 0)).at, cst(2026, 10, 8, 9, 0, 0))
  // Night before 春节 (2027-02-05 – 2027-02-13) → 2027-02-15 (Monday) 09:00
  assert.deepEqual(nextBoundary(official, cst(2027, 2, 4, 19, 0, 0)).at, cst(2027, 2, 15, 9, 0, 0))
  // Friday 12:30 stays in the afternoon window of the same day
  assert.deepEqual(nextBoundary(official, cst(2026, 12, 18, 12, 30, 0)).at, cst(2026, 12, 18, 14, 0, 0))
})

test('custom windows, including midnight end', () => {
  const sched = createSchedule({
    peakWindows: [{ start: '23:00', end: '24:00' }, { start: 'bad', end: 'x' }],
    peakDays: [1, 2, 3, 4, 5],
  })
  assert.deepEqual(sched.windows.map(w => windowLabel(w)), ['23:00–24:00'])
  const inside = phaseAt(sched, cst(2026, 12, 17, 23, 30, 0))
  assert.equal(inside.peak, true)
  const b = nextBoundary(sched, cst(2026, 12, 17, 23, 30, 0))
  assert.equal(b.to, 'offpeak')
  assert.equal(b.at, cst(2026, 12, 18, 0, 0, 0))
  // 00:00 next day is off-peak
  assert.equal(phaseAt(sched, cst(2026, 12, 18, 0, 0, 0)).peak, false)
})

test('explicit empty peakWindows means never peak', () => {
  const sched = createSchedule({ peakWindows: [] })
  assert.equal(sched.windows.length, 0)
  assert.equal(phaseAt(sched, cst(2026, 12, 17, 10, 0, 0)).peak, false)
  assert.equal(nextBoundary(sched, cst(2026, 12, 17, 10, 0, 0)), null)
})

test('timezone handling: localParts and formatMoment', () => {
  const parts = localParts(official, cst(2026, 12, 17, 9, 30, 0))
  assert.deepEqual({ date: parts.date, time: parts.time, weekday: parts.weekday }, {
    date: '2026-12-17', time: '09:30', weekday: 4,
  })
  // A UTC instant that is already the next day in Beijing time
  const p2 = localParts(official, Date.UTC(2026, 11, 17, 16, 30, 0)) // 00:30 CST on 12-18
  assert.equal(p2.date, '2026-12-18')
  assert.equal(p2.time, '00:30')
  // Same-day moment prints HH:mm; another day prints MM-DD HH:mm
  assert.equal(formatMoment(official, cst(2026, 12, 17, 12, 0, 0), cst(2026, 12, 17, 9, 0, 0)), '12:00')
  assert.equal(formatMoment(official, cst(2026, 12, 21, 9, 0, 0), cst(2026, 12, 18, 19, 0, 0)), '12-21 09:00')
})

test('invalid timezone falls back to Asia/Shanghai', () => {
  const sched = createSchedule({ timezone: 'Not/AZone' })
  assert.equal(sched.timezone, 'Asia/Shanghai')
  const customTz = createSchedule({ timezone: 'UTC' })
  // 09:00 UTC = 17:00 CST; in UTC the schedule is evaluated on UTC wall time
  assert.equal(phaseAt(customTz, Date.UTC(2026, 11, 17, 9, 30, 0)).peak, true)
  assert.equal(phaseAt(customTz, Date.UTC(2026, 11, 17, 1, 30, 0)).peak, false)
})