# Native Pi Tempo Tracking — Design and Implementation Plan

**Status:** Proposed; no runtime behavior has been changed.

## Decision summary

- Implement capture as a **native Pi extension**, not through `@hsingjui/pi-hooks`.
- Keep Pi's ledger, config, state, and Tempo worklogs separate from Claude Code's.
- Preserve the existing attention-accounting invariant across both tools by reconciling their ledgers through one source-aware coordinator.
- Register `/tempo` as a native Pi extension command so it runs without an LLM turn.
- Ship the feature as an explicit experimental opt-in from `environment-setup`.

## Context

The current Tempo v2 integration has two layers:

1. Claude Code hooks append small classified events to a daily JSONL ledger.
2. `timeline.mjs` and `reconcile.mjs` convert those events into idempotent Tempo worklogs.

Most of the system is not Claude-specific. Ticket resolution, attention windows, rounding, state diffing, Jira validation, and Tempo POST/PUT behavior can be reused. Pi only needs a native event capture adapter and source-aware reconciliation.

Relevant Pi APIs verified from its documentation:

- Global extensions are auto-discovered from `~/.pi/agent/extensions/*.ts` or `~/.pi/agent/extensions/*/index.ts` and support `/reload`.
- `session_start`, `before_agent_start`, `tool_result`, `user_bash`, and `session_shutdown` provide the required lifecycle surface.
- `input` exposes its source as `interactive`, `rpc`, or `extension`.
- `ctx.mode` distinguishes `tui`, `rpc`, `json`, and `print` execution.
- `ctx.sessionManager.getSessionId()` returns the session UUID; `getSessionFile()` returns the path and may be absent for in-memory sessions.
- `pi.registerCommand()` registers native slash commands, which are handled before input events and do not start an agent turn.
- `PI_CODING_AGENT_DIR` overrides Pi's default global config root (`~/.pi/agent`).

## Goals

1. Automatically account for human attention while working through Pi.
2. Create separate Tempo worklogs with a Pi-specific description, such as `Pi — attention-tracked`.
3. Preserve the current guarantee that concurrent or alternating agent sessions do not mint overlapping time.
4. Reuse the existing ticket-resolution and Tempo posting behavior.
5. Keep capture fail-open: tracking must never block prompts, tools, shutdown, or Pi startup.
6. Support per-session ticket overrides and manual reconciliation through `/tempo`.
7. Keep non-interactive Pi work (`print`, JSON, RPC, extension-generated turns, temp-dir automation) from creating attention time.

## Non-goals

- Replacing Tempo or `atl` integration.
- Tracking model execution duration or token usage.
- Storing prompt text, tool output, or source code in the ledger.
- Automatically enabling Zeit-Bucket classification for Pi.
- Installing a project-local extension; tracking is per developer and global.
- Making Pi depend on `@hsingjui/pi-hooks`.

## Why a native extension

A native extension avoids the compatibility gaps in the Claude-style hook adapter:

- Pi's real session UUID is available through `getSessionId()`; the hook adapter currently exposes the session file path, which the existing tracker rejects as an unsafe session ID.
- Native `input` and `ctx.mode` expose whether a turn is interactive or headless.
- Native `/tempo` can execute directly without a prompt template or LLM turn.
- Tool names and inputs can be handled using Pi's actual event shapes.
- There is no third-party runtime dependency in the tracking hot path.

## Storage layout

Resolve Pi's config root as:

```text
PI_CONFIG_DIR = $PI_CODING_AGENT_DIR or ~/.pi/agent
```

Store Pi tracking data below it:

```text
$PI_CONFIG_DIR/tempo-tracking/
├── config.json
├── ledger/
│   └── YYYY-MM-DD.jsonl
├── state/
│   ├── YYYY-MM-DD.json
│   └── YYYY-MM-DD.preview.json
├── issue-cache.json
├── tempo.log
└── .disabled
```

Deploy the extension to:

```text
$PI_CONFIG_DIR/extensions/tempo-tracking/index.ts
```

Shared reconciler code should move to a tool-neutral location:

```text
${XDG_DATA_HOME:-~/.local/share}/enthus/tempo-tracking/
```

A neutral profile manifest lists configured roots without containing credentials:

```json
{
  "profiles": [
    { "id": "claude", "root": "~/.claude/tempo-tracking" },
    { "id": "pi", "root": "~/.pi/agent/tempo-tracking" }
  ]
}
```

Each profile retains its own token-bearing `config.json`, ledger, state, log, disabled marker, and description prefix. Token files should be created with mode `0600`; tracking directories should not be group/world writable.

## Ledger format

Reuse the existing event schema and add an explicit source:

```json
{"ts":1730000000,"sid":"pi-<uuid>","source":"pi","kind":"prompt","dir":"/repo"}
{"ts":1730000030,"sid":"pi-<uuid>","source":"pi","kind":"tool","dir":"/repo","ticketHint":"NX-1234"}
{"ts":1730000060,"sid":"pi-<uuid>","source":"pi","kind":"answer","dir":"/repo"}
{"ts":1730000070,"sid":"pi-<uuid>","source":"pi","kind":"override","ticket":"NX-1234"}
```

Rules:

- Prefix Pi session UUIDs with `pi-` to avoid any theoretical cross-source collision.
- Do not record prompt text, shell commands, tool responses, model names, or file contents.
- `source` is required for new Pi events. Existing Claude events without `source` are interpreted as `claude` for backward compatibility.
- Append one bounded JSON line with `O_APPEND`; parsing remains tolerant of malformed/truncated lines.

## Pi event mapping

| Pi event | Ledger behavior |
| --- | --- |
| `session_start` | Append `session-start` with UUID and cwd. It supplies directory evidence but does not create time. Ignore duplicate reload notifications for the same session in one extension instance. |
| `input` | Store the pending input source in memory only; do not append yet because a later handler may intercept it. |
| `before_agent_start` | Append `prompt`. It is human attention only when the pending source is `interactive` and `ctx.mode === "tui"`; otherwise add `hl: true`. Default to headless if the source is unknown. |
| Successful `tool_result` | Append `tool` with derived directory and optional ticket hint. Ignore failed results for parity with Claude's current `PostToolUse` hook. |
| Successful `ask_user_question` result | Append `answer`; this is the Pi equivalent of Claude's `AskUserQuestion` completion. Match both `ask_user_question` and `AskUserQuestion` defensively. |
| `user_bash` | Append a human `prompt` event because this is a direct user interaction. It may also carry `ticketHint` when the command acts on a Jira/GitHub ticket. |
| `agent_end` / `agent_settled` | No event. Model completion is not proof of user attention. |
| `session_shutdown` | No network work. Optionally clear in-memory pending input state only. |

The extension must wrap every handler in a narrow `try/catch` and return normally on failure. It must not start timers, watchers, or network requests from its factory or lifecycle handlers.

## Directory and ticket evidence

Reuse the current evidence rules:

1. Per-session `/tempo ticket` override.
2. Jira key from the current git branch.
3. Ticket hint from a command that acts on a Jira issue, GitHub issue, or PR.
4. Nearest ancestor `.tempo-ticket` file.
5. Personal fallback ticket, if configured.

For tool events:

- Prefer `input.file_path` or `input.path` when present.
- Otherwise use `ctx.cwd`.
- For bash, recognize a leading/embedded `cd` using the existing conservative parser.
- Only treat mutating/action commands as ticket evidence; list/search/read-only commands must not claim a ticket.
- Validate every non-fallback candidate through Jira exactly as the current reconciler does.

## Separate worklogs without double counting

Running two independent reconcilers would be incorrect. If the user alternates between Claude Code and Pi, each ledger could independently claim the same wall-clock interval, violating the current bounded-attention invariant.

Therefore, storage and worklogs remain separate, but **attention arbitration is shared**:

1. The coordinator loads today's and yesterday's events from every configured profile.
2. It tags legacy Claude events as `source: "claude"` and preserves Pi's explicit source.
3. It drops headless attention globally.
4. It sorts all attention events together and creates one non-overlapping timeline.
5. Each window belongs to the source/session of the interaction that opened it (the current forward-fill behavior).
6. Ticket resolution uses that source's evidence and config.
7. Seconds are aggregated by `(source, ticket)`.
8. Minimum-duration, final-day folding, and rounding are applied per source profile.
9. Tempo actions are diffed against the source profile's own state file and use its description prefix.

Example:

```text
09:00 Claude prompt
09:05 Pi prompt
09:12 Pi prompt
```

The 09:00–09:05 window belongs to Claude; 09:05–09:12 belongs to Pi. The two worklogs remain distinguishable, while total booked time remains seven minutes rather than twelve.

A single coordinator lock is required so legacy and source-aware reconcilers cannot race. Use a neutral state path, for example:

```text
${XDG_STATE_HOME:-~/.local/state}/enthus/tempo-tracking/reconcile.lock
```

The stale-lock behavior remains ten minutes. One profile's missing config, disabled marker, dry-run setting, or API failure must not prevent the other profile from being evaluated.

## Rounding trade-off

Separate source worklogs are rounded separately. With a five-minute increment, switching tools can add more rounding overhead than one combined worklog.

Recommended default:

- Keep Claude's existing `round_to_minutes` unchanged.
- Default Pi to `round_to_minutes: 1` during the pilot to minimize source-splitting inflation.
- Make the value explicit in Pi's config and review dry-run totals before live posting.

The coordinator must never round the same source/ticket total more than once.

## Pi configuration

Proposed default:

```json
{
  "tempo_api_token": "...",
  "jira_account_id": "...",
  "min_duration_seconds": 300,
  "round_to_minutes": 1,
  "bridge_minutes": 15,
  "tail_minutes": 5,
  "description_prefix": "Pi",
  "dry_run": true
}
```

Behavior:

- Preserve the personal fallback rules from Claude tracking.
- Never seed the retired shared fallback `NX-15045`.
- Leave `fallback_ticket` absent when the developer chooses not to track unresolved work.
- Do not copy `bucket_projects` by default; Zeit-Bucket auto-fill remains separately opt-in.
- Pi may reuse the same Tempo API token/account as Claude after explicit confirmation, but it persists an independent config so either integration can be disabled or rotated independently.

## `/tempo` native command

Register with `pi.registerCommand("tempo", ...)`, not as a prompt template. Native commands are handled before input events, so status/control operations neither call the model nor mint attention time.

Supported verbs should match Claude:

```text
/tempo status
/tempo ticket NX-1234
/tempo clear
/tempo reconcile
/tempo on
/tempo off
```

Implementation rules:

- Obtain the current UUID from `ctx.sessionManager.getSessionId()` and prefix it with `pi-`.
- `ticket` and `clear` append override events to Pi's ledger.
- `status` reports Pi attention/state and may include a compact combined-source total.
- `run` invokes the shared coordinator with Pi included; it must not run a Pi-only timeline.
- Validate arguments before any write or spawn.
- Show results through `ctx.ui.notify()` or a bounded custom UI view; do not inject command output into model context.

## Installation and menu integration

Proposed repository changes:

```text
assets/pi/extensions/tempo-tracking/index.ts
src/pi_menu.js
src/pi_tempo_tracking.js
scripts/tempo-tracking/reconcile-all.mjs
scripts/tempo-tracking/profile-config.mjs
```

Refactor existing shared files rather than duplicating them:

```text
scripts/tempo-tracking/timeline.mjs
scripts/tempo-tracking/reconcile.mjs
scripts/tempo-tracking/tempo-cli.mjs
scripts/tempo-tracking/bucket.mjs
```

Menu proposal:

```text
π Pi ►
  🕐 Tempo Time Tracking
```

`configurePiTempoTracking()` should:

1. Resolve `PI_CODING_AGENT_DIR`.
2. Check `node`, `pi`, and `atl` prerequisites.
3. Detect Jira account ID using the existing logic.
4. Prompt for/verify a Tempo token, optionally seeding from an existing Claude profile after explicit confirmation.
5. Prompt for a personal fallback ticket.
6. Write Pi config atomically with restrictive permissions and `dry_run: true` for initial rollout.
7. Deploy the native extension and shared coordinator scripts.
8. Update the profile manifest atomically.
9. Install or refresh one unified launchd agent.
10. Ask the developer to run `/reload` or restart Pi.

The unattended update path should reconcile deployed files only when Pi's `config.json` already exists. It must never opt a developer in or prompt during headless updates.

## Launchd and non-macOS behavior

Use one launchd label for all configured profiles:

```text
de.enthus.tempo-reconcile
```

Its command should invoke the neutral source-aware coordinator every 15 minutes and at login, using `zsh -lc` so the developer's Node/`atl` path resolves as it does today.

Migration rules:

- Refresh the existing Claude-only plist in place instead of installing a second competing agent.
- Keep backward-compatible Claude CLI/reconciler wrappers during migration.
- Do not delete the old deployment until the coordinator and profile manifest are valid.
- On non-macOS systems, `/tempo reconcile` remains the supported manual path unless a future systemd/cron installer is designed.

## Failure and privacy properties

- Capture is append-only, local, synchronous, and fail-open.
- No Tempo or Jira requests happen inside Pi event handlers.
- Ledger lines contain timestamp, source, safe session ID, event kind, directory, and optional ticket only.
- Prompt text, command text, tool output, file content, and model responses are never persisted.
- Atomic temp-write-and-rename remains mandatory for config, state, caches, and the profile manifest.
- A malformed Pi ledger line is dropped rather than failing reconciliation.
- A Tempo failure updates no posted state and is retried on the next run.
- A missing/deleted worklog retains the current PUT-404-then-POST behavior.
- Pi extension errors may be logged at bounded rate, but must not spam notifications or interrupt work.

## Test plan

### Pure extension/classification tests

- Interactive TUI input becomes a non-headless `prompt`.
- RPC, print, JSON, extension-generated, and unknown-source turns become `hl: true`.
- Session UUID is prefixed and validated.
- `session_start` supplies directory evidence but no attention.
- `ask_user_question` produces `answer` only after a successful result.
- File tools derive the expected directory.
- Bash ticket hints follow the current action-vs-read-only rules.
- `user_bash` creates attention without storing the command.
- No event contains prompt text, tool output, or file content.
- Handler failures do not throw through Pi.

### Source-aware timeline tests

- Interleaved Claude/Pi prompts produce a single non-overlapping timeline.
- Window ownership follows the event that opened the window.
- Concurrent sessions within one source remain bounded.
- Headless Pi attention is removed without removing its tool evidence.
- Pi and Claude totals aggregate to no more than the global attention timeline.
- Ticket resolution uses the correct source profile and fallback.
- Pi and Claude create distinct plans/state/worklog descriptions.
- Per-source rounding occurs exactly once.
- One disabled/dry-run/failing profile does not block the other.

### Setup and migration tests

- Extension deployment is idempotent.
- Custom `PI_CODING_AGENT_DIR` is honored.
- Unrelated Pi extensions/settings are untouched.
- Config and manifest writes are atomic and token config is mode `0600`.
- Machines without Pi config remain untouched on headless update.
- Existing Claude-only installs continue posting during migration.
- Only one launchd coordinator is loaded.
- Failed migration leaves the previous working reconciler intact.

### End-to-end dry-run validation

1. Enable Pi tracking with `dry_run: true`.
2. `/reload` Pi.
3. Work in one Jira branch through both Claude Code and Pi.
4. Exercise direct prompts, tools, `ask_user_question`, and `!` commands.
5. Set and clear a Pi session override.
6. Run `/tempo preview`, then `/tempo reconcile`.
7. Verify separate Claude/Pi plans and descriptions.
8. Verify their combined seconds do not exceed the global attention timeline.
9. Compare one pilot day against expected manual time before disabling dry-run.

## Rollout plan

1. **Refactor only:** extract source-neutral reconciler/profile code while keeping Claude behavior and tests unchanged.
2. **Native extension in dry-run:** ship Pi capture and `/tempo`, defaulting Pi to dry-run.
3. **Cross-source pilot:** run both tools for several days and inspect overlap, ticket attribution, rounding, and headless suppression.
4. **Live opt-in:** require explicit confirmation to remove `dry_run` for Pi.
5. **General experimental availability:** keep opt-in; do not add Pi tracking to unattended setup defaults.

## Acceptance criteria

- Pi events appear in Pi's own daily ledger after `/reload`.
- Pi's worklogs are separately identifiable in Tempo.
- Alternating between Claude Code and Pi cannot double-book the same attention interval.
- Headless Pi executions mint no time.
- `/tempo ticket`, `clear`, `status`, `run`, `on`, and `off` work without an LLM turn.
- Existing Claude tracking remains behaviorally unchanged for developers who do not enable Pi.
- Setup/reconcile remains idempotent and fail-open.
- All unit, migration, and dry-run integration tests pass before live rollout.

## Open decisions before implementation

1. Final Tempo description string: `Pi` versus `Pi coding agent`.
2. Whether Pi should copy existing Claude credentials after confirmation or always prompt independently.
3. Whether the neutral runtime/profile manifest should follow XDG paths exactly on macOS or use a fixed `~/.local` path.
4. Whether one-minute Pi rounding is acceptable to Tempo/reporting stakeholders.
5. Whether direct `user_bash` should remain an attention event if usage data shows it produces unexpected totals.
