# Changelog

## 0.2.0 — 2026-12-25

- Adapt to DeepSeek Harness 0.4.0-alpha.1: verified against a real `web`
  profile (session panel card, `conversation.input.left` quick toggle, the
  `/peakvalley` HTTP routes, peak-hour parking before any model request and
  automatic off-peak resume with notice injection). No host API change was
  needed for the plugin to keep working on 0.4.0.
- Widen the `@deepseek-ai/schemastery` peer range to
  `^3.18.1 || >=3.20.2-alpha.0 <4.0.0-0` so the prerelease shipped by DSH
  0.4.0-alpha.1 (`3.20.2-alpha.3`) is covered.
- Publish the package to npm (`dsh plugin --profile <name> add dsh-peakvalley`),
  and document the npm install path in both READMEs.

## 0.1.8 — 2026-12-25

- Remove the `engines.dsh` declaration (`>=0.3.0-rc.3 <0.4.0`) from
  `package.json`, so the plugin no longer declares a DSH version range;
  `engines.node` stays `>=20`. Update the install requirements and
  compatibility notes in the Chinese and English READMEs, and bump package
  and `package-lock.json` to 0.1.8.

## 0.1.7 — 2026-12-18

- Simplify the composer quick switch to a single two-character status word
  instead of the "峰时暂停" label plus an On/Off/Waiting suffix:
  - peak, enabled: "暂停" / "Pause" (amber dot and text);
  - peak with a parked turn: "等待" / "Wait" (amber border and text);
  - off-peak, enabled: "继续" / "Continue" (green dot and text);
  - session switch off: "直通" / "Bypass" (gray dot);
  - globally disabled: "停用" / "Disabled"; non-DeepSeek: "豁免" / "Exempt";
  - loading: "读取" / "Loading"; poll failure: "重试" / "Retry" (red);
  - toggle failure: "失败" / "Failed" (red).
- Update the quick-switch accessible labels for peak vs off-peak, keep a fixed
  two-character status slot to avoid layout jumps, and make error styling take
  precedence over the paused border when a release request fails.
- Add tests for the two-character Chinese copy, short English labels and
  phase-specific "暂停 / 继续 / 直通" rendering and colours (61 tests total);
  update the Chinese and English READMEs; bump package and `package-lock.json`
  to 0.1.7.

## 0.1.6 — 2026-12-18

- Clarify the composer quick-switch wording: the label is now "峰时暂停" /
  "Peak pause" instead of the ambiguous "峰谷", and the enabled/disabled/paused
  states read "开" / "关" / "等待中" ("On" / "Off" / "Waiting") while the
  aria labels and tooltips describe the peak-hour pause explicitly.
- Update Chinese and English READMEs; bump package and `package-lock.json` to
  0.1.6.

## 0.1.5 — 2026-12-18

- Make the peak-parked state visible on the composer quick switch
  (`conversation.input.left`, id `peakvalley-quick`): while a new turn of the
  current session is parked during peak, the switch shows "峰谷 已暂停" /
  "Peak Paused" with an amber border and state text instead of "开" / "On".
  The tooltip and accessible label show the number of waiting turns and the
  auto-resume time (`next.label`); clicking the paused switch still turns the
  session switch off and releases the parked turn immediately. This also covers
  a brand-new session's first prompt, whose in-conversation pause notice has to
  wait for the resumed step under DSH's session-log rules, so the composer no
  longer looks silently stuck.
- Update the session panel held copy ("已暂停" / "paused") to match the quick
  switch, and add client tests for the paused quick state, tooltip/aria text,
  no-boundary fallback and release-by-click behavior (59 tests total).
- Update the Chinese and English READMEs; bump package and `package-lock.json`
  to 0.1.5.

## 0.1.4 — 2026-12-18

- Polish quick-switch error feedback in `conversation.input.left`:
  - `/peakvalley/toggle` failures (non-2xx HTTP or network errors) still roll
    back the optimistic switch and now visibly show "失败" / "Failed" on the
    quick switch itself; the detailed reason is placed in `title` and
    `aria-label`, the button remains clickable to retry, and the next success
    (retry click or the 4 s poll) clears both the error text and error styling.
  - `GET /peakvalley/state` failures now show compact retry feedback on the
    quick switch both on initial load ("重试" / "Retry") and during polling with
    a cached state (keeps the last known switch value while showing a red
    dot/text "重试" / "Retry"); clicking retries the state request. The panel
    card keeps its detailed failure view and now distinguishes toggle failures
    from state-load failures.
  - Shared per-session state, the single 4 s poll, document-relative endpoints,
    DeepSeek-only gating, default-on persistence and steer semantics are
    unchanged.
- Add client tests for toggle failure rollback + visible error + retry/success
  clearing, and for poll failures with and without cached state (57 tests
  total).
- Update the Chinese and English READMEs; bump package and `package-lock.json`
  to 0.1.4.

## 0.1.3 — 2026-12-17

- Add an always-visible per-session quick switch in the composer tool row
  (`conversation.input.left`, id `peakvalley-quick`, `role=switch`) so the
  peak/off-peak switch is visible and clickable as soon as a session opens,
  without opening the Session panel. It shows phase colour, on/off state and a
  tooltip; non-DeepSeek sessions show "Unaffected" and are disabled, a globally
  disabled plugin shows "Disabled", and load failures show "Retry".
- Share one per-session store and one 4 s polling timer between the quick
  switch and the Session panel card. Toggling in either place updates both
  immediately (optimistic update, serialized `/peakvalley/toggle` POST,
  rollback on error), keeping the existing per-session persistence and switch
  semantics.
- Declare `@deepseek-ai/dsh-client-ui-conversation` in `dsh.client.inject`
  (the slot was verified against DSH 0.3.0-rc.3 and 0.3.0-rc.4 sources).
- Expand the client tests to cover both slots, quick-switch rendering and
  clicks, document-relative endpoints, shared state and a single polling timer,
  and disabled non-DeepSeek/plugin-off states (53 tests total).
- Update the Chinese and English READMEs; sync `package-lock.json` to 0.1.3.

## 0.1.2 — 2026-12-17

- Restart compensation for requirement #6: remember sessions parked at peak in
  the state file (`parked`), resume them at startup through
  `sessionController.resolveAgent` (falling back to `agents.resume` in a bare
  profile), and re-apply the current phase: off-peak wakes immediately with a
  steer resume notice in the same step as the restored message; peak keeps the
  session registered until the off-peak boundary. Sessions restored by the UI
  or other means are caught by an `agent/created` listener; non-DeepSeek
  sessions and sessions with the switch off are not woken (unless a parked
  marker from the plugin exists).
- Extract the system-head latch into `lib/system-head.js` and add unit tests for
  it, the parked markers, restart recovery, and the client's document-relative
  endpoint resolution (48 tests total).
- Sync `package-lock.json` to the package version.

## 0.1.1 — 2026-12-17

- Replace the deprecated synchronous session event reads with the live
  `session.surface.systemNodes` projection and a per-session system-head latch
  fed by `session/event`.
- Use document-relative paths for the panel's `peakvalley/state` and
  `peakvalley/toggle` requests, so reverse-proxy subpath mounts resolve.
- Add the plugin icon (`./icon`) and a single-image detail document
  (`meta.detail` in English and Chinese).

## 0.1.0 — 2026-12-17

First public release.

- Peak / off-peak gating on `agent/pre-step`: during DeepSeek's peak hours, a new
  turn of a DeepSeek-model session is parked before any model request is made;
  steps after the first (`step > 1`) always pass, so a running turn finishes its
  tool calls uninterrupted.
- Automatic resume at the off-peak boundary (boundary timer + periodic tick +
  per-step evaluation), with no user confirmation.
- Grace window: roots already running when peak begins — and their sub-agents —
  finish their turn; background jobs are never killed, and turns they wake up
  during peak are parked like any other new turn.
- Session-scoped, persisted switch (default on), toggleable from the Session
  panel card, the `/peakvalley [on|off|status]` slash command, or the bundled
  HTTP routes.
- Short notices in the conversation when a turn is parked and when it resumes
  (`source.kind = "peakvalley"`, `form = "notice"`).
- Configurable schedule: timezone, peak weekdays, peak windows, holidays
  (built-in 2026/2027 table + extra dates), DeepSeek matcher, notice templates
  and tick interval.
- DeepSeek detection covers both the provider id and the model id
  (case-insensitive substring, default `deepseek`), so official routes and
  third-party gateways serving DeepSeek models are both handled; other models
  are never affected.
- Unit tests: 37 cases (`node --test`) covering schedule maths, persistence and
  the controller state machine.