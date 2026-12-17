/**
 * Plugin configuration: defaults, coercion, and the DeepSeek model matcher.
 * Kept free of any DSH imports so unit tests can exercise it directly.
 */

export const DEFAULT_CONFIG = Object.freeze({
  /** Master switch for the whole plugin. */
  enabled: true,
  /** Whether a session that has never been toggled starts with scheduling ON. */
  defaultSessionEnabled: true,
  /** IANA timezone the schedule is expressed in. */
  timezone: 'Asia/Shanghai',
  /** ISO weekdays (1 = Monday … 7 = Sunday) that may contain peak windows. */
  peakDays: [1, 2, 3, 4, 5],
  /** Daily peak windows, [start, end) in local wall-clock time. */
  peakWindows: [
    { start: '09:00', end: '12:00' },
    { start: '14:00', end: '18:00' },
  ],
  /** When true, dates in `holidays` are off-peak all day. */
  holidaysEnabled: true,
  /** Include the bundled 2026/2027 statutory holiday table. */
  builtinHolidays: true,
  /** Extra dates (YYYY-MM-DD) treated as off-peak all day. */
  holidayDates: [],
  /** Case-insensitive substring tested against provider id and model id. */
  deepseekPattern: 'deepseek',
  /** Templates for the short notices inserted into the conversation. */
  messages: {
    paused: '⏳ 峰时（{peakWindow}）已暂停处理，将于 {resumeAt} 进入谷时后自动继续。',
    resumed: '▶️ 已进入谷时，自动继续处理。',
    resumedManual: '▶️ 已关闭本会话的峰谷调度，继续处理。',
  },
  /** Safety-net re-evaluation interval in milliseconds. */
  tickMs: 30000,
})

export const DEFAULT_MESSAGES = DEFAULT_CONFIG.messages

function boolOr(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function nonEmptyString(value, fallback) {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback
}

/**
 * Merge a raw config object (possibly partial or untrusted) with the defaults.
 * Invalid values silently fall back to defaults so the plugin never crashes
 * on a malformed config row.
 */
export function resolveConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const rawMessages = source.messages && typeof source.messages === 'object' ? source.messages : {}
  const tickMsRaw = Number(source.tickMs)
  const tickMs = Number.isFinite(tickMsRaw)
    ? Math.min(3_600_000, Math.max(1_000, Math.floor(tickMsRaw)))
    : DEFAULT_CONFIG.tickMs
  return {
    enabled: boolOr(source.enabled, DEFAULT_CONFIG.enabled),
    defaultSessionEnabled: boolOr(source.defaultSessionEnabled, DEFAULT_CONFIG.defaultSessionEnabled),
    timezone: nonEmptyString(source.timezone, DEFAULT_CONFIG.timezone),
    peakDays: Array.isArray(source.peakDays) ? source.peakDays.slice() : DEFAULT_CONFIG.peakDays.slice(),
    peakWindows: Array.isArray(source.peakWindows)
      ? source.peakWindows.map(w => (w && typeof w === 'object' ? { start: w.start, end: w.end } : w))
      : DEFAULT_CONFIG.peakWindows.map(w => ({ ...w })),
    holidaysEnabled: boolOr(source.holidaysEnabled, DEFAULT_CONFIG.holidaysEnabled),
    builtinHolidays: boolOr(source.builtinHolidays, DEFAULT_CONFIG.builtinHolidays),
    holidayDates: Array.isArray(source.holidayDates) ? source.holidayDates.slice() : [],
    deepseekPattern: nonEmptyString(source.deepseekPattern, DEFAULT_CONFIG.deepseekPattern),
    messages: {
      paused: nonEmptyString(rawMessages.paused, DEFAULT_MESSAGES.paused),
      resumed: nonEmptyString(rawMessages.resumed, DEFAULT_MESSAGES.resumed),
      resumedManual: nonEmptyString(rawMessages.resumedManual, DEFAULT_MESSAGES.resumedManual),
    },
    tickMs,
  }
}

/**
 * Decide whether a model selection belongs to DeepSeek. The check is a plain
 * case-insensitive substring test against both the provider id and the model
 * id so that official DeepSeek routes (`deepseek-official`, `deepseek-account`)
 * and third-party gateways exposing DeepSeek models (`workbuddy` +
 * `deepseek-v4.1-flash`) are both covered.
 *
 * @param {{provider?: unknown, model?: unknown} | null | undefined} selection
 * @param {string} [pattern]
 */
export function isDeepSeekSelection(selection, pattern = DEFAULT_CONFIG.deepseekPattern) {
  if (!selection || typeof selection !== 'object') return false
  const needle = String(pattern || DEFAULT_CONFIG.deepseekPattern).toLowerCase()
  if (!needle) return false
  const provider = typeof selection.provider === 'string' ? selection.provider : ''
  const model = typeof selection.model === 'string' ? selection.model : ''
  return `${provider} ${model}`.toLowerCase().includes(needle)
}

/** Replace `{name}` placeholders in a notice template; unknown keys stay as-is. */
export function renderTemplate(template, values) {
  if (typeof template !== 'string') return ''
  return template.replace(/\{(\w+)\}/g, (whole, key) => (
    Object.prototype.hasOwnProperty.call(values, key) && values[key] !== undefined
      ? String(values[key])
      : whole
  ))
}