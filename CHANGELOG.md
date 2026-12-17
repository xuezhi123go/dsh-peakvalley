# Changelog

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