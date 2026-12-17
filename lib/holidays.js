/**
 * Built-in statutory holiday dates (China, Asia/Shanghai) used by the default
 * peak schedule.
 *
 * Source: 国务院办公厅《关于 2026 年部分节假日安排的通知》（国办发明电〔2025〕7 号）
 *         国务院办公厅《关于 2027 年部分节假日安排的通知》（国办发明电〔2026〕10 号）
 *
 * Each entry lists every calendar date covered by the holiday (weekend days are
 * included for completeness; weekends are never peak days anyway). 调休补班日
 * (weekend make-up workdays) are intentionally NOT listed: DeepSeek's official
 * off-peak wording treats weekends — including make-up workdays — as off-peak.
 *
 * To customise, either edit `holidayDates` in the plugin config (appended to
 * these) or set `builtinHolidays: false` and supply the complete list there.
 */

function range(start, end) {
  const out = []
  const [sy, sm, sd] = start.split('-').map(Number)
  const cursor = new Date(Date.UTC(sy, sm - 1, sd))
  const last = Date.UTC(...end.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))))
  while (cursor.getTime() <= last) {
    out.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return out
}

/** @type {Readonly<Record<string, readonly string[]>>} */
export const BUILTIN_HOLIDAYS = Object.freeze({
  '2026': Object.freeze([
    ...range('2026-01-01', '2026-01-03'), // 元旦
    ...range('2026-02-15', '2026-02-23'), // 春节
    ...range('2026-04-04', '2026-04-06'), // 清明节
    ...range('2026-05-01', '2026-05-05'), // 劳动节
    ...range('2026-06-19', '2026-06-21'), // 端午节
    ...range('2026-09-25', '2026-09-27'), // 中秋节
    ...range('2026-10-01', '2026-10-07'), // 国庆节
  ]),
  '2027': Object.freeze([
    ...range('2027-01-01', '2027-01-03'), // 元旦
    ...range('2027-02-05', '2027-02-13'), // 春节
    ...range('2027-04-03', '2027-04-05'), // 清明节
    ...range('2027-05-01', '2027-05-05'), // 劳动节
    ...range('2027-06-09', '2027-06-09'), // 端午节
    ...range('2027-09-15', '2027-09-15'), // 中秋节
    ...range('2027-10-01', '2027-10-07'), // 国庆节
  ]),
})

/** Flatten the built-in tables into one Set of `YYYY-MM-DD` strings. */
export function builtinHolidaySet() {
  const set = new Set()
  for (const year of Object.keys(BUILTIN_HOLIDAYS)) {
    for (const date of BUILTIN_HOLIDAYS[year]) set.add(date)
  }
  return set
}