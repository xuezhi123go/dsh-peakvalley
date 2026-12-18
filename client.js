/**
 * dsh-peakvalley — browser half.
 *
 * Registers two entries that share one per-session store and the host's
 * document-relative peakvalley HTTP routes:
 *  - conversation.input.left: a compact always-visible quick switch in the
 *    composer tool row (no need to open the Session panel);
 *  - conversation.session.panel.section: the detailed "峰谷调度" card in the
 *    Session panel.
 *
 * Both views subscribe to the same state and one 4 s poll per session, and
 * either switch updates both immediately. A session whose model is not
 * DeepSeek shows as unaffected and its quick switch is disabled.
 */
window.__ModuleLoader__.load({
  id: 'dsh-peakvalley',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const NS = 'peakvalley'
    const POLL_MS = 4000

    const zh = {
      'section.label': '峰谷调度',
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
      'quick.aria.peak': '当前峰时：峰时自动暂停已开启，点击关闭本会话的峰时自动暂停并立即继续',
      'quick.aria.offpeak': '当前谷时：峰时自动暂停已开启，消息继续发送；点击关闭本会话的峰时自动暂停',
      'quick.aria.off': '峰时自动暂停已关闭，本会话消息直通发送；点击重新开启本会话的峰时自动暂停',
      'quick.aria.paused': '峰时已暂停，{when} 后自动继续；点击关闭本会话的峰时自动暂停并立即继续',
      'quick.aria.pausedNoTime': '峰时已暂停；点击关闭本会话的峰时自动暂停并立即继续',
      'quick.title.paused': '峰时已暂停：{count} 个新回合等待中，{when} 后自动继续；点击关闭峰时暂停并立即继续',
      'quick.title.pausedNoTime': '峰时已暂停：{count} 个新回合等待中；点击关闭峰时暂停并立即继续',
      'quick.aria.unaffected': '当前会话不是 DeepSeek 模型，峰时暂停豁免',
      'quick.aria.disabled': '峰时自动暂停插件已停用',
      'quick.aria.loading': '正在读取峰时暂停状态',
      'quick.aria.error': '峰时暂停状态读取失败，点击重试',
      'quick.aria.retry': '峰时暂停状态刷新失败，点击重试',
      'quick.aria.toggleFailed': '峰时暂停保存失败，点击重试',
      'quick.toggleFailed': '保存失败',
      'phase.peak': '峰时',
      'phase.offpeak': '谷时',
      'phase.peak.ends': '{when} 后进入谷时',
      'phase.offpeak.next': '下次峰时 {when}',
      'phase.offpeak.none': '暂无后续峰时',
      'held.count': '已暂停 {count} 个新回合',
      'held.auto': '{when} 后自动继续',
      'toggle.label': '峰时自动暂停',
      'toggle.desc.on': '已开启：峰时的新消息会在谷时自动继续',
      'toggle.desc.off': '已关闭：本会话不受峰谷影响',
      'toggle.aria': '切换本会话的峰时自动暂停',
      'scope.onlyDeepSeek': '仅对 DeepSeek 模型会话生效',
      'scope.deepseek': '当前会话使用 DeepSeek 模型',
      'scope.other': '当前会话不是 DeepSeek 模型，不受影响',
      'state.loading': '正在读取状态…',
      'state.error': '状态读取失败',
      'state.retry': '重试',
    }
    const en = {
      'section.label': 'Peak / off-peak',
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
      'quick.aria.peak': 'Peak hours: peak-hour pause is on; click to turn off automatic peak-hour pause for this session and continue now',
      'quick.aria.offpeak': 'Off-peak: peak-hour pause is on and messages continue normally; click to turn off automatic peak-hour pause for this session',
      'quick.aria.off': 'Peak-hour pause is off; messages bypass peak-hour waiting; click to turn on automatic peak-hour pause for this session',
      'quick.aria.paused': 'Paused for peak hours; resumes automatically at {when}; click to turn off peak pause and continue now',
      'quick.aria.pausedNoTime': 'Paused for peak hours; click to turn off peak pause and continue now',
      'quick.title.paused': 'Paused for peak hours: {count} new turn(s) waiting, auto-resume at {when}; click to turn off peak pause and continue now',
      'quick.title.pausedNoTime': 'Paused for peak hours: {count} new turn(s) waiting; click to turn off peak pause and continue now',
      'quick.aria.unaffected': 'This session is not on a DeepSeek model and is exempt from peak scheduling',
      'quick.aria.disabled': 'The peak scheduler plugin is disabled',
      'quick.aria.loading': 'Loading peak scheduler status',
      'quick.aria.error': 'Could not load peak scheduler status; click to retry',
      'quick.aria.retry': 'Could not refresh peak scheduler status; click to retry',
      'quick.aria.toggleFailed': 'Could not save peak scheduler switch; click to retry',
      'quick.toggleFailed': 'Save failed',
      'phase.peak': 'Peak hours',
      'phase.offpeak': 'Off-peak',
      'phase.peak.ends': 'Off-peak at {when}',
      'phase.offpeak.next': 'Next peak at {when}',
      'phase.offpeak.none': 'No upcoming peak',
      'held.count': '{count} new turn(s) paused',
      'held.auto': 'auto-resume at {when}',
      'toggle.label': 'Pause during peak hours',
      'toggle.desc.on': 'On: new messages wait and continue automatically off-peak',
      'toggle.desc.off': 'Off: this session ignores peak hours',
      'toggle.aria': 'Toggle peak-hour pause for this session',
      'scope.onlyDeepSeek': 'Applies to DeepSeek-model sessions only',
      'scope.deepseek': 'This session uses a DeepSeek model',
      'scope.other': 'This session is not on a DeepSeek model and is unaffected',
      'state.loading': 'Loading…',
      'state.error': 'Could not load status',
      'state.retry': 'Retry',
    }

    async function getJson(url) {
      const res = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    }

    function errorText(err) {
      return String(err && err.message ? err.message : err)
    }

    // Shared per-session store: both slot components read and mutate the same
    // entry, so a toggle in one place is reflected immediately in the other.
    const entries = new Map()

    function entryFor(sessionId) {
      let entry = entries.get(sessionId)
      if (!entry) {
        entry = {
          sessionId,
          state: null,
          error: null,
          errorKind: null,
          busy: false,
          inFlight: null,
          timer: null,
          subscribers: 0,
          listeners: new Set(),
          mutationSeq: 0,
        }
        entries.set(sessionId, entry)
      }
      return entry
    }

    function emit(entry) {
      for (const listener of Array.from(entry.listeners)) {
        try {
          listener()
        } catch {
          // a stale listener should never break the shared store
        }
      }
    }

    function loadEntry(entry) {
      if (!entry.sessionId || entry.busy) return Promise.resolve()
      if (entry.inFlight) return entry.inFlight
      const seq = entry.mutationSeq
      let request
      request = (async () => {
        try {
          const data = await getJson(`peakvalley/state?session=${encodeURIComponent(entry.sessionId)}`)
          if (seq === entry.mutationSeq && !entry.busy && data && typeof data === 'object') {
            entry.state = data
            entry.error = null
            entry.errorKind = null
          }
        } catch (err) {
          if (seq === entry.mutationSeq && !entry.busy) {
            entry.error = errorText(err)
            entry.errorKind = 'poll'
          }
        } finally {
          if (entry.inFlight === request) entry.inFlight = null
          emit(entry)
        }
      })()
      entry.inFlight = request
      return request
    }

    async function toggleEntry(entry) {
      if (!entry.sessionId || entry.busy || !entry.state || entry.state.pluginEnabled === false) return
      const previous = entry.state
      const desired = previous.enabled !== true
      entry.busy = true
      entry.mutationSeq += 1
      const seq = entry.mutationSeq
      entry.error = null
      entry.errorKind = null
      entry.state = { ...previous, enabled: desired }
      emit(entry)
      try {
        const res = await fetch('peakvalley/toggle', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ session: entry.sessionId, enabled: desired }),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = await res.json()
        if (seq === entry.mutationSeq) {
          entry.state = data && typeof data === 'object' ? data : { ...previous, enabled: desired }
          entry.error = null
          entry.errorKind = null
        }
      } catch (err) {
        if (seq === entry.mutationSeq) {
          entry.state = previous
          entry.error = errorText(err)
          entry.errorKind = 'toggle'
        }
      } finally {
        if (seq === entry.mutationSeq) entry.busy = false
        emit(entry)
      }
    }

    function usePeakValleyState(sessionId) {
      const entry = entryFor(sessionId || '')
      const [, setTick] = useState(0)
      useEffect(() => {
        if (!sessionId) return undefined
        const onUpdate = () => setTick(value => (value + 1) % 1000000)
        entry.listeners.add(onUpdate)
        entry.subscribers += 1
        if (entry.subscribers === 1) {
          loadEntry(entry)
          entry.timer = setInterval(() => { loadEntry(entry) }, POLL_MS)
        } else if (!entry.inFlight && !entry.busy && !entry.state) {
          loadEntry(entry)
        }
        return () => {
          entry.listeners.delete(onUpdate)
          entry.subscribers = Math.max(0, entry.subscribers - 1)
          if (entry.subscribers === 0 && entry.timer !== null) {
            clearInterval(entry.timer)
            entry.timer = null
          }
        }
      }, [entry, sessionId])
      return entry
    }

    const styles = {
      root: {
        display: 'flex', flexDirection: 'column', gap: '10px',
        fontSize: '13px', lineHeight: 1.5,
        color: 'var(--dsw-alias-label-primary, inherit)',
      },
      row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      dot: { width: '8px', height: '8px', borderRadius: '50%', display: 'inline-block', flex: 'none' },
      phase: { fontWeight: 600 },
      muted: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)' },
      secondary: { color: 'var(--dsw-alias-label-secondary, #6b7280)' },
      toggleRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' },
      toggleText: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
      switchButton: on => ({
        width: '36px', height: '20px', borderRadius: '10px', border: 'none', padding: 0,
        position: 'relative', flex: 'none', cursor: 'pointer',
        background: on ? 'var(--dsw-alias-state-business-primary, #3b82f6)' : 'var(--dsw-alias-border-l3, #9aa1ab)',
        transition: 'background 120ms ease',
      }),
      thumb: on => ({
        position: 'absolute', top: '2px', left: on ? '18px' : '2px', width: '16px', height: '16px',
        borderRadius: '50%', background: '#fff', transition: 'left 120ms ease',
        boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
      }),
      retry: {
        border: 'none', background: 'transparent', padding: 0, cursor: 'pointer',
        color: 'var(--dsw-alias-state-business-primary, #3b82f6)', font: 'inherit',
      },
      quickButton: {
        display: 'inline-flex', alignItems: 'center', gap: '6px', flex: 'none',
        height: '28px', padding: '0 10px', borderRadius: '999px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28))',
        background: 'transparent', color: 'var(--dsw-alias-label-primary, inherit)',
        fontSize: '12px', lineHeight: 1, whiteSpace: 'nowrap', font: 'inherit',
        transition: 'opacity 120ms ease, background 120ms ease',
      },
      quickState: {
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
        minWidth: '2em', textAlign: 'center', fontWeight: 500,
      },
      quickButtonError: { borderColor: 'var(--dsw-alias-state-error-primary, rgba(220, 38, 38, 0.65))' },
      quickStateError: { color: 'var(--dsw-alias-state-error-primary, #dc2626)', fontWeight: 600 },
      quickStatePeak: { color: 'var(--dsw-alias-state-warn-primary, #d97706)', fontWeight: 600 },
      quickStateOffpeak: { color: 'var(--dsw-alias-state-success-primary, #16a34a)', fontWeight: 600 },
      quickButtonPaused: { borderColor: 'var(--dsw-alias-state-warn-primary, rgba(217, 119, 6, 0.65))' },
      quickStatePaused: { color: 'var(--dsw-alias-state-warn-primary, #d97706)', fontWeight: 600 },
    }

    function PeakValleySection(props) {
      const { sessionId, t } = props
      const translate = typeof t === 'function' ? t : key => key
      const entry = usePeakValleyState(sessionId)
      if (!sessionId) return null
      const { state, error, errorKind, busy } = entry
      const toggleError = !!error && errorKind === 'toggle'

      if (!state) {
        return h('div', { style: styles.root, 'data-peakvalley-section': '' },
          h('div', { style: styles.row },
            error
              ? h('span', { style: styles.secondary }, translate('state.error'))
              : h('span', { style: styles.muted }, translate('state.loading')),
            error
              ? h('button', { type: 'button', style: styles.retry, onClick: () => loadEntry(entry) }, translate('state.retry'))
              : null,
          ),
        )
      }

      const peak = state.phase === 'peak'
      const enabled = state.enabled === true
      const windowText = state.window ? `${state.window.start}–${state.window.end}` : ''
      const whenLabel = state.next && state.next.label ? state.next.label : ''

      const phaseParts = []
      phaseParts.push(peak ? translate('phase.peak') : translate('phase.offpeak'))
      if (peak) {
        if (windowText) phaseParts.push(windowText)
        if (whenLabel) phaseParts.push(translate('phase.peak.ends', { when: whenLabel }))
      } else if (whenLabel) {
        phaseParts.push(translate('phase.offpeak.next', { when: whenLabel }))
      } else {
        phaseParts.push(translate('phase.offpeak.none'))
      }

      const dotColor = peak
        ? 'var(--dsw-alias-state-warn-primary, #d97706)'
        : 'var(--dsw-alias-state-success-primary, #16a34a)'

      return h('div', { style: styles.root, 'data-peakvalley-section': '' },
        h('div', { style: styles.row },
          h('span', { style: { ...styles.dot, background: dotColor }, 'aria-hidden': true }),
          h('span', { style: styles.phase }, phaseParts[0]),
          h('span', { style: styles.secondary }, phaseParts.slice(1).join(' · ')),
        ),
        peak && state.held
          ? h('div', { style: { ...styles.row, ...styles.secondary } },
            h('span', null, translate('held.count', { count: state.heldCount || 1 })),
            whenLabel ? h('span', null, translate('held.auto', { when: whenLabel })) : null,
          )
          : null,
        h('div', { style: styles.toggleRow },
          h('div', { style: styles.toggleText },
            h('span', { style: { fontWeight: 500 } }, translate('toggle.label')),
            h('span', { style: styles.muted }, enabled ? translate('toggle.desc.on') : translate('toggle.desc.off')),
          ),
          h('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': enabled,
            'aria-label': translate('toggle.aria'),
            'aria-disabled': !state.pluginEnabled,
            disabled: busy || state.pluginEnabled === false,
            style: { ...styles.switchButton(enabled && state.pluginEnabled !== false), opacity: state.pluginEnabled === false ? 0.45 : 1 },
            onClick: () => toggleEntry(entry),
          }, h('span', { style: styles.thumb(enabled && state.pluginEnabled !== false), 'aria-hidden': true })),
        ),
        h('div', { style: { ...styles.row, ...styles.muted } },
          h('span', null, state.deepseek === true
            ? translate('scope.deepseek')
            : state.deepseek === false
              ? translate('scope.other')
              : translate('scope.onlyDeepSeek')),
        ),
        error
          ? h('div', { style: { ...styles.row, ...styles.secondary } },
            h('span', { title: error }, translate(toggleError ? 'quick.toggleFailed' : 'state.error')),
            h('button', {
              type: 'button',
              style: styles.retry,
              onClick: () => toggleError ? toggleEntry(entry) : loadEntry(entry),
            }, translate('state.retry')),
          )
          : null,
      )
    }

    function PeakValleyQuickToggle(props) {
      const { sessionId, t } = props
      const translate = typeof t === 'function' ? t : key => key
      const entry = usePeakValleyState(sessionId)
      if (!sessionId) return null
      const { state, error, errorKind, busy } = entry

      const loading = !state
      const pluginDisabled = !!state && state.pluginEnabled === false
      const unaffected = !!state && state.deepseek === false
      // GET /state failures use "poll"; POST /toggle failures use "toggle".
      const pollError = !!error && errorKind !== 'toggle'
      const toggleError = !!state && !!error && errorKind === 'toggle'
      const errorActive = pollError || toggleError
      const canRetry = pollError
      const disabled = canRetry
        ? false
        : loading
          ? true
          : toggleError
            ? busy
            : (busy || pluginDisabled || unaffected)
      const enabled = !!state && state.enabled === true
      const peak = !!state && state.phase === 'peak'
      const paused = !!state && enabled && peak && state.held === true && !pluginDisabled && !unaffected
      const whenLabel = state && state.next && state.next.label ? state.next.label : ''
      const heldCount = state && state.heldCount ? state.heldCount : 1

      let statusKey
      if (loading) statusKey = canRetry ? 'quick.state.error' : 'quick.state.loading'
      else if (canRetry) statusKey = 'quick.state.retry'
      else if (toggleError) statusKey = 'quick.state.toggleFailed'
      else if (pluginDisabled) statusKey = 'quick.state.disabled'
      else if (unaffected) statusKey = 'quick.state.unaffected'
      else if (paused) statusKey = 'quick.state.paused'
      else if (!enabled) statusKey = 'quick.state.off'
      else statusKey = peak ? 'quick.state.peak' : 'quick.state.offpeak'

      let ariaKey
      if (loading) ariaKey = canRetry ? 'quick.aria.error' : 'quick.aria.loading'
      else if (canRetry) ariaKey = 'quick.aria.retry'
      else if (toggleError) ariaKey = 'quick.aria.toggleFailed'
      else if (pluginDisabled) ariaKey = 'quick.aria.disabled'
      else if (unaffected) ariaKey = 'quick.aria.unaffected'
      else if (paused) ariaKey = whenLabel ? 'quick.aria.paused' : 'quick.aria.pausedNoTime'
      else ariaKey = !enabled ? 'quick.aria.off' : peak ? 'quick.aria.peak' : 'quick.aria.offpeak'

      const errorDetail = error ? `: ${error}` : ''
      const ariaLabel = errorActive
        ? `${translate(ariaKey)}${errorDetail}`
        : paused && whenLabel
          ? translate(ariaKey, { when: whenLabel })
          : translate(ariaKey)

      let title
      if (canRetry) {
        title = `${translate('state.error')}${errorDetail}`
      } else if (toggleError) {
        title = `${translate('quick.toggleFailed')}${errorDetail}`
      } else if (loading) {
        title = translate('state.loading')
      } else if (paused) {
        title = whenLabel
          ? translate('quick.title.paused', { count: heldCount, when: whenLabel })
          : translate('quick.title.pausedNoTime', { count: heldCount })
      } else if (unaffected) {
        const phase = peak ? translate('phase.peak') : translate('phase.offpeak')
        title = `${phase} · ${translate('scope.other')}`
      } else if (pluginDisabled) {
        title = translate('quick.aria.disabled')
      } else {
        const phase = peak ? translate('phase.peak') : translate('phase.offpeak')
        title = `${phase} · ${translate(enabled ? 'toggle.desc.on' : 'toggle.desc.off')}`
      }

      let dotColor
      if (errorActive) dotColor = 'var(--dsw-alias-state-error-primary, #dc2626)'
      else if (!state || unaffected || pluginDisabled || !enabled) dotColor = 'var(--dsw-alias-label-tertiary, #8a8f98)'
      else if (peak) dotColor = 'var(--dsw-alias-state-warn-primary, #d97706)'
      else dotColor = 'var(--dsw-alias-state-success-primary, #16a34a)'

      let stateStyle
      if (errorActive) stateStyle = { ...styles.quickState, ...styles.quickStateError }
      else if (paused) stateStyle = { ...styles.quickState, ...styles.quickStatePaused }
      else if (statusKey === 'quick.state.peak') stateStyle = { ...styles.quickState, ...styles.quickStatePeak }
      else if (statusKey === 'quick.state.offpeak') stateStyle = { ...styles.quickState, ...styles.quickStateOffpeak }
      else stateStyle = styles.quickState

      const onClick = () => {
        if (canRetry) return loadEntry(entry)
        if (disabled) return undefined
        return toggleEntry(entry)
      }

      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': state ? enabled : false,
        'aria-label': ariaLabel,
        'aria-busy': busy ? 'true' : undefined,
        'data-peakvalley-quick': '',
        'data-peakvalley-status': statusKey,
        'data-peakvalley-phase': state && state.phase ? state.phase : undefined,
        'data-peakvalley-held': paused ? 'true' : undefined,
        'data-peakvalley-error': errorActive ? (toggleError ? 'toggle' : 'poll') : undefined,
        disabled,
        title,
        style: {
          ...styles.quickButton,
          ...(errorActive ? styles.quickButtonError : null),
          ...(paused && !errorActive ? styles.quickButtonPaused : null),
          opacity: disabled && !errorActive ? 0.55 : 1,
          cursor: disabled ? 'default' : 'pointer',
        },
        onClick,
      },
      h('span', { style: { ...styles.dot, width: '7px', height: '7px', background: dotColor }, 'aria-hidden': true }),
      h('span', { style: stateStyle }, translate(statusKey)))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'peakvalley: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section',
          id: 'peakvalley',
          order: 40,
          label: () => t('section.label'),
          locale: NS,
        }, PeakValleySection))
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'peakvalley-quick',
          order: 20,
          locale: NS,
        }, PeakValleyQuickToggle))
      },
    }
  },
})