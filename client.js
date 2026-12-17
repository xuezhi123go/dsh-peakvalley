/**
 * dsh-peakvalley — browser half.
 *
 * Adds a "峰谷调度" section to the Session panel (conversation.session.panel.section)
 * with the current phase and the per-session switch button. Data comes from the
 * host half's peakvalley HTTP routes (document-relative same-origin fetch, so
 * the page base — root, a reverse-proxy mount, or a remote gateway — resolves).
 */
window.__ModuleLoader__.load({
  id: 'dsh-peakvalley',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'peakvalley'

    const zh = {
      'section.label': '峰谷调度',
      'phase.peak': '峰时',
      'phase.offpeak': '谷时',
      'phase.peak.ends': '{when} 后进入谷时',
      'phase.offpeak.next': '下次峰时 {when}',
      'phase.offpeak.none': '暂无后续峰时',
      'held.count': '已挂起 {count} 个新回合',
      'held.auto': '{when} 自动继续',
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
      'phase.peak': 'Peak hours',
      'phase.offpeak': 'Off-peak',
      'phase.peak.ends': 'Off-peak at {when}',
      'phase.offpeak.next': 'Next peak at {when}',
      'phase.offpeak.none': 'No upcoming peak',
      'held.count': '{count} new turn(s) parked',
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
    }

    function PeakValleySection(props) {
      const { sessionId, t } = props
      const translate = typeof t === 'function' ? t : key => key
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const aliveRef = useRef(true)

      const load = useCallback(async () => {
        try {
          const data = await getJson(`peakvalley/state?session=${encodeURIComponent(sessionId)}`)
          if (aliveRef.current) {
            setState(data)
            setError(null)
          }
        } catch (err) {
          if (aliveRef.current) setError(String(err && err.message ? err.message : err))
        }
      }, [sessionId])

      useEffect(() => {
        aliveRef.current = true
        load()
        const timer = setInterval(load, 4000)
        return () => {
          aliveRef.current = false
          clearInterval(timer)
        }
      }, [load])

      const onToggle = useCallback(async () => {
        if (!state || busy) return
        setBusy(true)
        try {
          const res = await fetch('peakvalley/toggle', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ session: sessionId, enabled: !state.enabled }),
          })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const data = await res.json()
          if (aliveRef.current) {
            setState(data)
            setError(null)
          }
        } catch (err) {
          if (aliveRef.current) setError(String(err && err.message ? err.message : err))
        } finally {
          if (aliveRef.current) setBusy(false)
        }
      }, [sessionId, state, busy])

      if (!state) {
        return h('div', { style: styles.root, 'data-peakvalley-section': '' },
          h('div', { style: styles.row },
            error
              ? h('span', { style: styles.secondary }, translate('state.error'))
              : h('span', { style: styles.muted }, translate('state.loading')),
            error
              ? h('button', { type: 'button', style: styles.retry, onClick: load }, translate('state.retry'))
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
            onClick: onToggle,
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
            h('span', null, translate('state.error')),
            h('button', { type: 'button', style: styles.retry, onClick: load }, translate('state.retry')),
          )
          : null,
      )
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
      },
    }
  },
})