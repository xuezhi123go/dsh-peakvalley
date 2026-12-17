# dsh-peakvalley — DeepSeek peak / off-peak scheduler for DeepSeek Harness

English | [简体中文](./README.zh-CN.md)

During DeepSeek's official **peak hours**, this plugin parks **new turns** of DeepSeek-model sessions in DeepSeek Harness (DSH) before any model request is made, so they cost nothing while peak rates apply. A turn that is already running finishes normally — tool calls are never interrupted. When **off-peak** hours begin, parked messages continue automatically, with no user confirmation.

Every session has its own switch (on by default, persisted across restarts). Toggle it from the Session panel card or with the `/peakvalley` slash command.

> Community plugin, not affiliated with DeepSeek. The schedule follows [DeepSeek's official API pricing page](https://api-docs.deepseek.com/quick_start/pricing); if the official window changes, override it in the config.

## Features

- **Parks only new turns**: gating happens at `agent/pre-step` (step 1), before any model request; `step > 1` always passes.
- **Never interrupts a running turn**: roots that were running when peak began (and their sub-agents) are put on a grace list until the turn ends; background jobs are not killed.
- **Automatic resume**: boundary timer (re-armed in ≤ 10 minute segments) + 30 s safety tick + a fresh check on every pre-step. Sleep, restart and clock jumps are re-evaluated against the current time, so nothing gets stuck.
- **DeepSeek sessions only**: matched as a case-insensitive substring against both the provider id and the model id (default `deepseek`), covering official routes and third-party gateways serving DeepSeek models. Other models are unaffected.
- **Per-session switch**: on by default; persisted per session in `$DSH_HOME/storages/peakvalley/state.json`.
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

Requires DeepSeek Harness Desktop 0.3.0-rc.3 or newer (`<0.4.0`) and Node.js 20+.

Fully quit DeepSeek Harness Desktop first, then install into the `desktop` profile with DSH's own plugin command:

```bash
# Prebuilt package attached to the GitHub release (recommended)
dsh plugin --profile desktop add https://github.com/xuezhi123go/dsh-peakvalley/releases/download/v0.1.0/dsh-peakvalley-0.1.0.tgz

# Or download dsh-peakvalley-0.1.0.tgz from the release page and install locally
dsh plugin --profile desktop add ./dsh-peakvalley-0.1.0.tgz
```

`dsh plugin add` records the plugin in the profile's `dependencies` and — because the package declares `dsh.bundle.patch` — appends it to `dsh.profile.bundles`. The bundled `cordis.patch.yml` inserts the plugin row, so no manual editing of `cordis.patch.yml` is needed. Restart DSH afterwards.

<details>
<summary>Manual install (equivalent profile config)</summary>

Edit `~/.dsh/profiles/desktop/package.json`:

```json
{
  "dependencies": {
    "dsh-peakvalley": "https://github.com/xuezhi123go/dsh-peakvalley/releases/download/v0.1.0/dsh-peakvalley-0.1.0.tgz"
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

### Session panel card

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
- **Turns already running**: a root session that is running when peak starts is added to the grace list; its later steps (`step > 1`) and the first turns of sub-agents it spawns are allowed until the root hits `turn/end` or goes idle. New turns after that are parked as usual.
- **Background jobs / schedules / sub-agents**: local background processes are never killed and non-DeepSeek work is untouched; new DeepSeek turns they trigger during peak are parked and resumed off-peak like any other.
- **Automatic resume**: at the off-peak boundary all parked turns continue in order, with no confirmation. If the process restarts while turns are parked, the decision is re-made from the current time: off-peak lets them through, still-peak keeps waiting.
- **Notices**: parking and resuming insert a `user/message` (`source.kind = "peakvalley"`, `form = "notice"`), displayed as “context injection · peakvalley”. DSH's session log requires the first surface node to be a `system/message`, so when the *very first* prompt of a brand-new session is parked the two notices (paused → resumed) are written with the resumed step instead — the order is still: paused notice, resumed notice, your message, reply. Sessions that have already started a turn get the pause notice immediately.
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

Invalid or missing values fall back to defaults; a malformed config row never crashes the plugin.

## HTTP routes (used by the panel card)

Registered as a prefix route `/peakvalley` on the host `webServer` (same origin and login cookie as the Web UI):

- `GET /peakvalley/state?session=<sessionId>` → status JSON (phase, window, next boundary, parked count, switch, model check)
- `POST /peakvalley/toggle` with JSON body `{"session":"<sessionId>","enabled":true|false}` → toggle and return the new status

## Compatibility and limits

- Built for DeepSeek Harness 0.3.0-rc.3 (`engines.dsh: ">=0.3.0-rc.3 <0.4.0"`); no core changes, no extra services.
- Only acts at “new turn / new message” boundaries; turns already running (including tool calls) are never interrupted — by design.
- Aborting (stopping generation) while parked ends that turn and writes no notices.
- Non-DeepSeek model sessions are completely unaffected.

## Development

```bash
npm install
npm test        # node --test: 37 cases (schedule maths, persistence, controller state machine)
```

Layout:

```
index.js           host entry: Config schema, controller wiring, /peakvalley routes and command
client.js          browser side: session panel “峰谷调度” card
lib/config.js      defaults, coercion, DeepSeek matcher
lib/schedule.js    pure time logic: phase, next boundary, holidays
lib/holidays.js    built-in 2026/2027 statutory holiday table
lib/store.js       per-session switch persistence (atomic JSON write)
lib/controller.js  state machine: park / release / grace list / notices
cordis.patch.yml   plugin bundle row
locale/            zh / en titles and descriptions
test/              unit tests
```

## License

[MIT](./LICENSE)