# dsh-peakvalley — DeepSeek peak / off-peak scheduler for DeepSeek Harness

English | [简体中文](./README.zh-CN.md)

During DeepSeek's official **peak hours**, this plugin parks **new turns** of DeepSeek-model sessions in DeepSeek Harness (DSH) before any model request is made, so they cost nothing while peak rates apply. A turn that is already running finishes normally — tool calls are never interrupted. When **off-peak** hours begin, parked messages continue automatically, with no user confirmation.

Every session has its own switch (on by default, persisted across restarts). As soon as you open a session, a compact quick switch with a single short status word (Chinese: two characters, e.g. “暂停 / 等待 / 继续 / 直通”; English: “Pause / Wait / Continue / Bypass”) is always visible in the composer tool row; toggle it there, from the Session panel card (the two stay in sync), or with the `/peakvalley` slash command.

> Community plugin, not affiliated with DeepSeek. The schedule follows [DeepSeek's official API pricing page](https://api-docs.deepseek.com/quick_start/pricing); if the official window changes, override it in the config.

## Features

- **Parks only new turns**: gating happens at `agent/pre-step` (step 1), before any model request; `step > 1` always passes.
- **Never interrupts a running turn**: roots that were running when peak began (and their sub-agents) are put on a grace list until the turn ends; background jobs are not killed.
- **Automatic resume**: boundary timer (re-armed in ≤ 10 minute segments) + 30 s safety tick + a fresh check on every pre-step. Wake-from-sleep, clock jumps and process restarts are re-evaluated against the current time and released automatically (restart compensation is described under “Behaviour notes → Automatic resume”).
- **DeepSeek sessions only**: matched as a case-insensitive substring against both the provider id and the model id (default `deepseek`), covering official routes and third-party gateways serving DeepSeek models. Other models are unaffected.
- **Per-session switch**: on by default; persisted per session in `$DSH_HOME/storages/peakvalley/state.json`.
- **Composer quick switch**: visible and clickable as soon as a session opens via the `conversation.input.left` slot, without opening the Session panel; it shares the state and polling with the panel card and shows only one short status word: amber “Pause” during peak when enabled, “Wait” with an amber highlight while a new turn is held (tooltip/accessible label show the waiting count and when it will auto-resume), green “Continue” off-peak when enabled, gray “Bypass” when this session's switch is off, “Exempt” and disabled for non-DeepSeek sessions, “Disabled” when the plugin is off globally, and “Loading” while loading. Toggle failures roll back and show red “Failed” so you can click again to retry; state load/poll failures show red “Retry”.
- **Short notices**: a brief line is inserted into the conversation when a turn is parked and when it resumes (shown as “context injection · peakvalley …”).
- **Configurable**: timezone, weekdays, peak windows, holidays (built-in 2026/2027 Chinese statutory holiday table plus extra dates), the DeepSeek matcher and the notice texts.

## Default schedule

From DeepSeek's official API pricing page (Beijing time):

| Phase | When | Price |
| --- | --- | --- |
| Peak | Monday–Friday (excluding Chinese statutory holidays), 09:00–12:00 and 14:00–18:00 | Standard |
| Off-peak | Everything else, including weekends and statutory holidays all day | Half of peak (idle rate) |

The plugin bundles the statutory holiday dates for 2026 and 2027 published by China's State Council (`lib/holidays.js`); holidays are off-peak all day. Because the official wording says weekends are included, make-up working weekends stay off-peak too (no make-up workday modelling). For 2028+ add dates via `holidayDates`, or turn `builtinHolidays` off and supply your own table.

## Install

Requires DeepSeek Harness Desktop (no `engines.dsh` range is declared; verified against 0.3.0-rc.3, rc.4 and 0.4.0-alpha.1) and Node.js 20+.

### DeepSeek Harness Desktop (recommended)

Open DeepSeek Harness Desktop → **Plugins → Add plugin**, paste the release URL below (or the npm package name `dsh-peakvalley`), or choose the downloaded `dsh-peakvalley-0.2.0.tgz`, then follow the prompt and restart DSH if asked. Desktop manages its reserved `desktop` profile itself; installing through the plugin manager ensures the bundle lands in the active profile and the app triggers the reload.

```text
https://github.com/xuezhi123go/dsh-peakvalley/releases/download/v0.2.0/dsh-peakvalley-0.2.0.tgz
```

### Command line (`dsh web` / CLI / other profiles)

For `dsh web`, the CLI or a custom profile, use DSH's own plugin command (make sure the command's `DSH_HOME` and `--profile` match the target profile):

```bash
# From npm (published as dsh-peakvalley)
dsh plugin --profile desktop add dsh-peakvalley

# Prebuilt package attached to the GitHub release
dsh plugin --profile desktop add https://github.com/xuezhi123go/dsh-peakvalley/releases/download/v0.2.0/dsh-peakvalley-0.2.0.tgz

# Or download dsh-peakvalley-0.2.0.tgz from the release page and install locally
dsh plugin --profile desktop add ./dsh-peakvalley-0.2.0.tgz
```

`dsh plugin add` records the plugin in the profile's `dependencies` and — because the package declares `dsh.bundle.patch` — appends it to `dsh.profile.bundles`. The bundled `cordis.patch.yml` inserts the plugin row, so no manual editing of `cordis.patch.yml` is needed. Restart the corresponding DSH instance afterwards.

<details>
<summary>Manual install (equivalent profile config)</summary>

Edit `~/.dsh/profiles/desktop/package.json`:

```json
{
  "dependencies": {
    "dsh-peakvalley": "https://github.com/xuezhi123go/dsh-peakvalley/releases/download/v0.2.0/dsh-peakvalley-0.2.0.tgz"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "…existing items…",
        "dsh-peakvalley"
      ]
    }
  }
}
```

Then run `pnpm install` in the profile directory (or run `dsh plugin --profile desktop add …` again and let DSH do it).

</details>

## Usage

### Composer quick switch

In any session, the composer tool row (left of the input, after the plus / permission / Plan controls) keeps a compact quick switch (DSH slot `conversation.input.left`, `role=switch`) that shows a single short status word — no separate label or On/Off suffix, and no need to open the Session panel first:

- peak, enabled: amber dot and text “Pause”; hover shows the current phase and what clicking does;
- peak with a parked turn in this session: switches to “Wait” (amber border and text) so the session does not look silently stuck; its tooltip and accessible label show how many turns are waiting and when they will auto-resume; clicking turns this session's switch off and releases the parked turn immediately (the shared state updates the panel too);
- off-peak, enabled: green dot and text “Continue”, messages continue normally;
- session switch off: gray dot and text “Bypass”; click to turn automatic pause back on;
- clicking toggles this session immediately; it shares one session store and the `/peakvalley/state` and `/peakvalley/toggle` endpoints with the Session panel card, so both views update together (one 4 s poll per session);
- non-DeepSeek sessions show “Exempt” and are disabled; when the plugin is disabled globally it shows “Disabled”; when loading the state fails (on first load or on a later poll with a cached state) it shows red “Retry” and clicking retries the state request, restoring the state word on success; the detailed reason is in the tooltip and accessible label (`title` / `aria-label`);
- if `/peakvalley/toggle` fails (non-2xx HTTP or network error), the optimistic switch rolls back and the quick switch shows red “Failed”, with the reason in `title` / `aria-label`; the button stays clickable, clicking again retries, and the next success (retry click or the 4 s poll) clears both the error text and error styling.

### Session panel card

The Session panel card stays as the detailed view and shows the same state as the composer quick switch:

Open any session → **Session panel** (会话面板) → **峰谷调度**:

- current phase (`峰时` / `谷时`) with the active window or the next switch time;
- how many new turns of this session are parked (peak only);
- the **峰时自动暂停** switch: turning it off releases this session's parked turn immediately and writes a notice;
- whether the session's model counts as DeepSeek.

### Slash command

```
/peakvalley            show this session's status
/peakvalley status     same as above
/peakvalley off        turn the switch off (releases a parked turn now)
/peakvalley on         turn the switch back on
```

### Behaviour notes

- **What is parked**: new messages you send during peak, new turns woken by background-job completion notices, and turns triggered by scheduled reminders — as long as the session uses a DeepSeek model. They stop before the model request, stay “in progress”, and cost no tokens.
- **Turns already running**: a root session that is running when peak starts is added to the grace list; its later steps (`step > 1`) and the first turns of sub-agents it spawns are allowed until the root hits `turn/end` or goes idle. New turns after that are parked as usual. Messages sent with the **steer** button enter the running turn's next step (`step > 1`) and are processed with the current turn during peak (pausing steer would freeze a running turn at the step boundary); ordinary send/queue messages still start a new turn and are parked during peak.
- **Background jobs / schedules / sub-agents**: the plugin does **not** pause or kill local background processes or timers themselves — they keep running and cost no model tokens (unless a job calls an external model API on its own). Only the new DeepSeek turns they trigger during peak are parked and resumed off-peak. A sub-agent parked during peak resumes together with its root session at the off-peak boundary or when the root switch is turned off.
- **Automatic resume**: at the off-peak boundary all parked turns continue in order, with no confirmation; wake-from-sleep (same process) re-evaluates the current time and releases automatically. A **process restart** (killed or exited): DSH's default profile does not wake a restored pending inbox by itself after restart (`wakeDriver()` only runs on `send()`), so the plugin records parked session ids in the state file's `parked` list. On startup it resumes those sessions through `sessionController.resolveAgent` (falling back to `agents.resume` in a bare profile) and applies the current time: off-peak wakes immediately by steering a short resume notice into the same first step as the restored message (one model request), while peak registers the session and waits for the off-peak boundary. Sessions restored by the UI or other means are caught by the `agent/created` listener. Only DeepSeek sessions are handled; a session whose switch is off is not woken unless it carries the plugin's `parked` marker.
- **Notices**: parking and resuming insert a `user/message` (`source.kind = "peakvalley"`, `form = "notice"`), displayed as “context injection · peakvalley”. DSH's session log requires the first surface node to be a `system/message`, so when the *very first* prompt of a brand-new session is parked the two notices (paused → resumed) are written with the resumed step instead — the order is still: paused notice, resumed notice, your message, reply. Sessions that have already started a turn get the pause notice immediately. For a brand-new session whose first prompt is paused, the composer quick switch still shows “Wait” within the 4 s poll so the "in progress" status is not mistaken for a disconnect; click it to release immediately.
- **State file**: `$DSH_HOME/storages/peakvalley/state.json` (default `~/.dsh/storages/peakvalley/state.json`). Only non-default switches are stored (`{"version":1,"sessions":{"<session-id>":false}}`), written atomically; a corrupt file is ignored and repaired.

## Configuration

Override the plugin row (`id: peakvalley`) in the profile's `cordis.patch.yml`:

```yaml
- id: peakvalley
  name: dsh-peakvalley
  config:
    # all values below are the defaults
    enabled: true
    defaultSessionEnabled: true
    timezone: "Asia/Shanghai"
    peakDays: [1, 2, 3, 4, 5]          # 1 = Monday … 7 = Sunday
    peakWindows:
      - start: "09:00"
        end: "12:00"
      - start: "14:00"
        end: "18:00"
    holidaysEnabled: true
    builtinHolidays: true
    holidayDates: []                   # extra holidays, e.g. ["2026-12-25"]
    deepseekPattern: "deepseek"        # case-insensitive substring of provider or model
    messages:
      paused: "⏳ 峰时（{peakWindow}）已暂停处理，将于 {resumeAt} 进入谷时后自动继续。"
      resumed: "▶️ 已进入谷时，自动继续处理。"
      resumedManual: "▶️ 已关闭本会话的峰谷调度，继续处理。"
    tickMs: 30000                      # safety-net check interval, 1000–3600000 ms
```

| Option | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Master switch; when off nothing is parked and parked turns are released |
| `defaultSessionEnabled` | `true` | Whether a session that was never toggled starts enabled |
| `timezone` | `"Asia/Shanghai"` | IANA timezone of the schedule |
| `peakDays` | `[1,2,3,4,5]` | Weekdays that may contain peak windows (1 = Mon … 7 = Sun) |
| `peakWindows` | `09:00–12:00`, `14:00–18:00` | Daily peak windows `[start, end)` in local time; `end` may be `"24:00"` |
| `holidaysEnabled` | `true` | Treat holiday dates as off-peak all day |
| `builtinHolidays` | `true` | Use the bundled 2026/2027 statutory holiday table |
| `holidayDates` | `[]` | Extra holiday dates (`YYYY-MM-DD`) |
| `deepseekPattern` | `"deepseek"` | Case-insensitive substring matched against `provider` and `model` |
| `messages.paused` | see above | Paused notice template; placeholders `{peakWindow}` `{resumeAt}` `{time}` `{date}` |
| `messages.resumed` | see above | Automatic resume notice |
| `messages.resumedManual` | see above | Notice when released by turning the switch or plugin off |
| `tickMs` | `30000` | Safety-net re-evaluation interval in ms (1000–3600000) |

Invalid or missing values fall back to defaults; an empty `peakDays` / `peakWindows` list means no peak phase; a malformed config row never crashes the plugin.

## HTTP routes (shared by the quick switch and panel card)

Registered as a prefix route `/peakvalley` on the host `webServer` (same origin and login cookie as the Web UI):

- `GET /peakvalley/state?session=<sessionId>` → status JSON (phase, window, next boundary, parked count, switch, model check)
- `POST /peakvalley/toggle` with JSON body `{"session":"<sessionId>","enabled":true|false}` → toggle and return the new status

## Compatibility and limits

- No `engines.dsh` range is declared (the `conversation.input.left` slot and props were checked against DSH 0.3.0-rc.3, rc.4 and 0.4.0-alpha.1); no core changes, no extra services.
- Only acts at “new turn / new message” boundaries; turns already running (including tool calls and mid-turn steer messages) are never interrupted — by design.
- Aborting (stopping generation) while parked ends that turn; a paused notice already written stays, and no resumed notice is written.
- Avoid updating, reloading or uninstalling the plugin during peak: unload/reload releases parked turns from memory so they continue during peak, and the reloaded plugin does not re-catch the same pre-step.
- Process-restart continuation is handled by the plugin's startup compensation (see “Behaviour notes → Automatic resume”); only a deleted session or lost state file can prevent recovery.
- Non-DeepSeek model sessions are completely unaffected.

## Development

```bash
npm install
npm test        # node --test: 61 cases (schedule maths, persistence, controller state machine, restart recovery, system-head latch, client dual-slot quick switch/shared state, compact state words, error feedback/retry and relative URLs)
```

Layout:

```
index.js           host entry: Config schema, controller wiring, /peakvalley routes and command
client.js          browser side: composer short-word quick switch + session panel “峰谷调度” card (shared state)
lib/config.js      defaults, coercion, DeepSeek matcher
lib/schedule.js    pure time logic: phase, next boundary, holidays
lib/holidays.js    built-in 2026/2027 statutory holiday table
lib/store.js       per-session switch persistence (atomic JSON write)
lib/controller.js  state machine: park / release / grace list / notices
cordis.patch.yml   plugin bundle row
icon.svg           plugin icon (package.json ./icon)
docs/              single-image detail document and preview (meta.detail)
locale/            zh / en titles, descriptions and detail entry
test/              unit tests
```

## License

[MIT](./LICENSE)