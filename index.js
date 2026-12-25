/**
 * dsh-peakvalley — host half.
 *
 * DeepSeek peak / off-peak scheduler for DeepSeek Harness (DSH):
 *   - while DeepSeek's official peak hours apply, new turns of DeepSeek-model
 *     sessions are parked before any model request is made;
 *   - a turn that is already running is allowed to finish (tool calls are
 *     never interrupted);
 *   - at the off-peak boundary parked turns continue automatically;
 *   - every session has its own persisted switch (default on), controllable
 *     from the Session panel card, the `/peakvalley` slash command or HTTP.
 *
 * Works with stock DSH 0.3.0-rc.3 through 0.4.0-alpha.1 — no core changes, no extra services.
 */

import { randomUUID } from 'node:crypto'
import z from '@deepseek-ai/schemastery'
import { DEFAULT_CONFIG, isDeepSeekSelection, resolveConfig } from './lib/config.js'
import { createSchedule, windowLabel } from './lib/schedule.js'
import { createStore, defaultStatePath } from './lib/store.js'
import { createController } from './lib/controller.js'
import { createSystemHeadTracker } from './lib/system-head.js'

export const name = 'dsh-peakvalley'

/** Schemastery schema for `cordis.patch.yml` / plugin config (defaults shown). */
export const Config = z.object({
  enabled: z.boolean().default(DEFAULT_CONFIG.enabled).description('总开关：关闭后峰时不再暂停任何会话'),
  defaultSessionEnabled: z.boolean().default(DEFAULT_CONFIG.defaultSessionEnabled).description('新会话默认是否开启峰时暂停'),
  timezone: z.string().default(DEFAULT_CONFIG.timezone).description('时间表所用时区（IANA，如 Asia/Shanghai）'),
  peakDays: z.array(z.number()).default(DEFAULT_CONFIG.peakDays).description('可能有峰时的星期（1=周一 … 7=周日）'),
  peakWindows: z.array(z.object({
    start: z.string().default('09:00'),
    end: z.string().default('12:00'),
  })).default(DEFAULT_CONFIG.peakWindows).description('每日峰时时段 [start, end)，当地时间'),
  holidaysEnabled: z.boolean().default(DEFAULT_CONFIG.holidaysEnabled).description('法定节假日全天按谷时处理'),
  builtinHolidays: z.boolean().default(DEFAULT_CONFIG.builtinHolidays).description('使用内置的 2026/2027 法定节假日表'),
  holidayDates: z.array(z.string()).default([]).description('额外按节假日处理的日期（YYYY-MM-DD）'),
  deepseekPattern: z.string().default(DEFAULT_CONFIG.deepseekPattern).description('识别 DeepSeek 模型/提供方的匹配串（不区分大小写）'),
  messages: z.object({
    paused: z.string().default(DEFAULT_CONFIG.messages.paused),
    resumed: z.string().default(DEFAULT_CONFIG.messages.resumed),
    resumedManual: z.string().default(DEFAULT_CONFIG.messages.resumedManual),
  }).default(DEFAULT_CONFIG.messages).description('会话提示文案，可用占位符 {peakWindow} {resumeAt} {time}'),
  tickMs: z.number().default(DEFAULT_CONFIG.tickMs).description('兜底相位检查间隔（毫秒）'),
})

function json(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

function readJsonBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let done = false
    const finish = (error, value) => {
      if (done) return
      done = true
      if (error) reject(error)
      else resolve(value)
    }
    req.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      size += buf.length
      if (size > limit) {
        finish(new Error('body too large'))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        finish(null, text === '' ? {} : JSON.parse(text))
      } catch (error) {
        finish(error)
      }
    })
    req.on('error', error => finish(error))
  })
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  const schedule = createSchedule(config)

  const logger = ctx?.logger
  const log = message => {
    try { (logger?.info ?? logger?.debug ?? console.log)(message) } catch { /* logging is best effort */ }
  }
  const warn = message => {
    try { (logger?.warn ?? console.warn)(message) } catch { /* logging is best effort */ }
  }

  const store = createStore({
    filePath: defaultStatePath(process.env),
    defaultEnabled: config.defaultSessionEnabled,
    log: warn,
  })

  const serviceOf = serviceName => {
    try { return typeof ctx?.get === 'function' ? ctx.get(serviceName) : undefined } catch { return undefined }
  }

  const rootIdOf = agent => {
    try {
      const subagents = serviceOf('subagents')
      if (subagents && typeof subagents.rootOf === 'function') {
        const root = subagents.rootOf(agent)
        if (root && root.id !== undefined) return String(root.id)
      }
    } catch { /* ordinary agents resolve to themselves */ }
    return String(agent?.id ?? '')
  }

  const findRunningRootIds = () => {
    const out = []
    try {
      const agents = serviceOf('agents')
      if (!agents || typeof agents.list !== 'function') return out
      for (const agent of agents.list()) {
        try {
          if (!agent || agent.status !== 'running') continue
          if (rootIdOf(agent) !== String(agent.id ?? '')) continue // skip sub-agents
          out.push(String(agent.id))
        } catch { /* skip this agent */ }
      }
    } catch (error) {
      warn(`[peakvalley] cannot list agents: ${String(error)}`)
    }
    return out
  }

  const buildNoticeMessage = text => ({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'peakvalley', form: 'notice', summary: text },
  })

  /**
   * DSH's session log keeps its first surface node reserved for the step's
   * `system/message` (the "protected first surface head"). A `user/message`
   * appended before the session has ever entered a step would make the log
   * fail its format check on reload. So a notice is appended live only when a
   * system head already exists; otherwise appendNotice reports "not now" and
   * the controller defers the notice into the resumed step's messages.
   *
   * Read the supported live surface projection (never the deprecated
   * synchronous event reads) and latch a positive answer per session id: once
   * a system head is on the surface it stays there.
   */
  const systemHead = createSystemHeadTracker()
  const noteSystemHead = (session, event) => { systemHead.note(session, event) }
  const hasSystemHead = session => systemHead.has(session)

  const appendNotice = (agent, text) => {
    const session = agent?.session
    if (!session || typeof session.append !== 'function') return false
    if (!hasSystemHead(session)) return false
    session.append('user/message', buildNoticeMessage(text), { surfaceOp: 'append' })
    return true
  }

  const isDeepSeekAgent = agent => {
    try {
      const selection = agent && agent.model && typeof agent.model.current === 'function'
        ? agent.model.current()
        : undefined
      return isDeepSeekSelection(selection, config.deepseekPattern)
    } catch {
      return false
    }
  }

  const controller = createController({
    config,
    schedule,
    store,
    now: () => Date.now(),
    log: warn,
    rootIdOf,
    findRunningRootIds,
    appendNotice,
    buildNoticeMessage,
    isDeepSeekAgent,
  })

  // ── Interception points ────────────────────────────────────────────────
  ctx.effect(() => ctx.on('agent/pre-step', (payload, next) => controller.onPreStep(payload, next)), 'peakvalley: pre-step gate')
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    noteSystemHead(session, event)
    controller.onSessionEvent(session, event)
  }), 'peakvalley: session events')
  ctx.effect(() => ctx.on('agent/status', payload => controller.onAgentStatus(payload)), 'peakvalley: agent status')
  ctx.effect(() => ctx.on('agent/created', payload => {
    try {
      if (payload && payload.agent) controller.considerPendingAgent(payload.agent)
    } catch (error) {
      warn(`[peakvalley] pending recovery failed: ${String(error)}`)
    }
  }), 'peakvalley: agent created')

  controller.start()
  ctx.effect(() => () => controller.dispose(), 'peakvalley: dispose')

  // ── Restart compensation ───────────────────────────────────────────────
  // A turn parked at peak persists as an inbox item when the process dies, but
  // DSH's default profile does not wake a restored pending inbox on its own
  // (wakeDriver() only runs on send). Remember parked sessions in our state
  // file and, on startup, resume them through the session controller (or the
  // agent registry fallback) so the off-peak boundary releases them without
  // user action.
  const recoveryHandles = new Map()
  let recoveryStarted = false

  const recoverOne = async sessionId => {
    try {
      const sessionController = serviceOf('sessionController')
      let agent
      if (sessionController && typeof sessionController.resolveAgent === 'function') {
        const result = await sessionController.resolveAgent(sessionId)
        if (result && result.error) {
          const code = String(result.error.code ?? result.error.data?.code ?? '')
          if (code.includes('not-found')) store.clearParked(sessionId)
          else warn(`[peakvalley] cannot resume parked session ${sessionId}: ${String(result.error.message ?? result.error)}`)
          return
        }
        agent = result && result.agent
      } else {
        const agents = serviceOf('agents')
        if (!agents || typeof agents.resume !== 'function') return
        const defaults = serviceOf('agentDefaultModel')
        let selection
        try {
          selection = defaults && typeof defaults.currentSelection === 'function'
            ? defaults.currentSelection()
            : undefined
        } catch { selection = undefined }
        const agentOptions = selection && typeof selection === 'object' && selection.provider && selection.model
          ? {
              provider: selection.provider,
              model: selection.model,
              ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
            }
          : undefined
        const handle = await agents.resume({
          resumeSessionId: sessionId,
          ...(agentOptions === undefined ? {} : { agentOptions }),
        })
        recoveryHandles.set(sessionId, handle)
        agent = handle && handle.agent
      }
      if (!agent) {
        store.clearParked(sessionId)
        return
      }
      controller.considerPendingAgent(agent)
    } catch (error) {
      warn(`[peakvalley] cannot recover parked session ${sessionId}: ${String(error && error.message ? error.message : error)}`)
    }
  }

  const startRecovery = () => {
    if (recoveryStarted) return
    recoveryStarted = true
    const ids = typeof store.parkedSessions === 'function' ? store.parkedSessions() : []
    if (ids.length === 0) return
    ;(async () => {
      for (const id of ids) await recoverOne(id)
    })().catch(error => warn(`[peakvalley] restart recovery failed: ${String(error)}`))
  }

  // Prefer sessionController (desktop/web), which restores preset/model defaults
  // exactly like opening the session. If that service never appears (e.g. a
  // bare base profile), fall back to the agent registry shortly after boot.
  ctx.inject(['sessionController'], sessionCtx => {
    void sessionCtx
    startRecovery()
  })
  ctx.inject(['agents'], agentCtx => {
    void agentCtx
    const timer = setTimeout(() => { if (!recoveryStarted) startRecovery() }, 1500)
    if (timer && typeof timer.unref === 'function') timer.unref()
    ctx.effect(() => () => clearTimeout(timer), 'peakvalley: recovery timer')
  })
  ctx.effect(() => () => {
    for (const handle of recoveryHandles.values()) {
      try { handle.dispose() } catch { /* ignore */ }
    }
    recoveryHandles.clear()
  }, 'peakvalley: recovery handles')

  // ── Session panel / HTTP bridge ─────────────────────────────────────────
  const statusWithModel = sessionId => {
    const status = controller.getStatus(sessionId)
    let model = null
    try {
      const agents = serviceOf('agents')
      const agent = typeof agents?.get === 'function' ? agents.get(String(sessionId)) : undefined
      const selection = agent && agent.model && typeof agent.model.current === 'function' ? agent.model.current() : undefined
      if (selection && typeof selection === 'object') {
        model = { provider: selection.provider ?? null, model: selection.model ?? null }
        status.deepseek = isDeepSeekSelection(selection, config.deepseekPattern)
      } else {
        status.deepseek = null
      }
    } catch {
      status.deepseek = null
    }
    status.model = model
    return status
  }

  ctx.inject(['webServer'], webCtx => {
    const webServer = webCtx.webServer
    if (!webServer || typeof webServer.register !== 'function') return
    webCtx.effect(() => webServer.register({
      kind: 'prefix',
      path: '/peakvalley',
      handler: async (req, res) => {
        try {
          const url = new URL(req.url ?? '/', 'http://dsh.local')
          const method = req.method ?? 'GET'

          if (method === 'GET' && url.pathname === '/peakvalley/state') {
            const session = url.searchParams.get('session') ?? ''
            if (!session) return json(res, 400, { ok: false, error: 'missing session' })
            return json(res, 200, statusWithModel(session))
          }

          if (method === 'POST' && url.pathname === '/peakvalley/toggle') {
            let body
            try {
              body = await readJsonBody(req)
            } catch (error) {
              return json(res, 400, { ok: false, error: `invalid body: ${String(error && error.message ? error.message : error)}` })
            }
            const session = typeof body?.session === 'string' ? body.session : ''
            if (!session) return json(res, 400, { ok: false, error: 'missing session' })
            if (typeof body?.enabled !== 'boolean') return json(res, 400, { ok: false, error: 'enabled must be a boolean' })
            controller.setSessionEnabled(session, body.enabled)
            return json(res, 200, statusWithModel(session))
          }

          return json(res, 404, { ok: false, error: 'not found' })
        } catch (error) {
          try { json(res, 500, { ok: false, error: String(error && error.message ? error.message : error) }) } catch { /* connection gone */ }
        }
      },
    }), 'peakvalley: http routes')
  })

  // ── Slash command ───────────────────────────────────────────────────────
  const statusLine = sessionId => {
    const status = statusWithModel(sessionId)
    const chunks = [`峰谷调度：${status.enabled ? '已开启' : '已关闭'}`]
    if (status.phase === 'peak') {
      chunks.push(`当前峰时（${status.window ? windowLabel(status.window) : '—'}）`)
      if (status.held) chunks.push(`本会话有 ${status.heldCount} 个新回合已挂起`)
      if (status.next) chunks.push(`${status.next.label} 进入谷时后自动继续`)
    } else {
      chunks.push('当前谷时')
      if (status.next) chunks.push(`下次峰时 ${status.next.label}`)
    }
    if (status.deepseek === false) chunks.push('当前模型不是 DeepSeek，不受影响')
    return chunks.join('；')
  }

  ctx.inject(['commands'], cmdCtx => {
    const commands = cmdCtx.commands
    if (!commands || typeof commands.register !== 'function') return
    cmdCtx.effect(() => commands.register({
      name: 'peakvalley',
      description: 'DeepSeek 峰谷调度：查看或切换当前会话的峰时暂停开关（on | off | status）',
      input: { hint: '[on|off|status]' },
      handler: invocation => {
        const sid = String(invocation?.agent?.id ?? '')
        if (!sid) return { kind: 'error', text: '没有可用的会话' }
        const arg = String(invocation?.rawInput ?? '').trim().toLowerCase().split(/\s+/)[0] ?? ''
        try {
          if (arg === '' || arg === 'status') {
            return { kind: 'success', text: statusLine(sid) }
          }
          if (arg === 'on') {
            controller.setSessionEnabled(sid, true)
            return { kind: 'success', text: `已开启本会话的峰谷调度，峰时的新消息会在谷时自动继续。` }
          }
          if (arg === 'off') {
            const before = controller.getStatus(sid)
            controller.setSessionEnabled(sid, false)
            const released = before.held ? '已挂起的回合已立即继续。' : ''
            return { kind: 'success', text: `已关闭本会话的峰谷调度，${released}本会话不再受峰谷时段影响。` }
          }
          return { kind: 'error', text: '用法：/peakvalley [on|off|status]' }
        } catch (error) {
          return { kind: 'error', text: `峰谷调度操作失败：${String(error && error.message ? error.message : error)}` }
        }
      },
    }), 'peakvalley: /peakvalley command')
  })
}