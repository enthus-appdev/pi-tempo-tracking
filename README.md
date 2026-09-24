# pi-tempo-tracking

Native [pi](https://pi.dev) extension that tracks time spent interacting with Pi
and previews Tempo worklogs. Posting to Tempo is not implemented yet.

Time exists only *between user interactions*. Tool calls carry evidence about
which ticket you are working on, but never create or extend time. That keeps a
day's total bounded by hours you were genuinely engaged, no matter how many
agent turns run unattended.

## Status

Capture and accounting are implemented and tested. **Reconciliation — Jira
resolution, posting to Tempo, and scheduling — is not wired up yet**, so nothing
is sent to Tempo by this version.

See [`docs/DESIGN.md`](docs/DESIGN.md) for the original design proposal.
Preview and status use only the selected storage directory; they do not
merge independent stores.

## Install

This is an **internal** repository, so install over SSH — pi uses your
configured SSH keys, while the HTTPS shorthand would prompt for credentials:

```bash
pi install git:git@github.com:enthus-appdev/pi-tempo-tracking
```

Then reload pi (`/reload`) and run:

```text
/tempo setup
```

> pi loads extensions when a session starts, and refreshes git packages on
> startup. After updating, run `/reload` in any session that was already open —
> otherwise it keeps running the code it loaded at launch.

## Configuration

Open `/tempo` (or `/tempo config`) to view and change settings:

| Option | Default | Behavior |
| --- | --- | --- |
| **Storage directory** | `~/.pi/agent/tempo-tracking/`, honouring `PI_CODING_AGENT_DIR` | Choose an absolute or `~/...` path for all reads and writes. Blank restores the default; relative paths are rejected. |
| **Fallback issue** | None | Assign unresolved time to a personal Jira key. Blank clears it, so unresolved time is dropped. ESD issues and the retired shared fallback are rejected. Requires `/tempo setup`. |
| **Tracking** | On | Enable or disable event capture. |
| **Dry run** | Off | Saved for future reconciliation; this version never posts worklogs, regardless of the setting. Requires `/tempo setup`. |
| **Session ticket** | Automatic | Override ticket detection for this session. Shown when a branch ticket or active override is available; use `/tempo ticket` to enter another key. |

Escape cancels the storage and fallback dialogs without saving. Changes take
effect immediately. The storage selection persists in `storage.json` under
Pi's default tracking root; credentials and fallback are saved in `config.json`
inside the selected directory, alongside `ledger/`, state and `.disabled`.

Changing storage does not copy existing data or credentials, and there is no
cross-directory fallback. Run `/tempo setup` for a new directory. Use a dedicated
directory rather than another tracker's live storage to avoid sharing
credentials, controls or incompatible reconciliation state.

## Credentials

Two are needed:

| Credential | Used for | Where it comes from |
| --- | --- | --- |
| Tempo API token | Posting worklogs to `api.tempo.io` | Jira → Apps → Tempo → Settings (gear, bottom-left) → API Integration |
| `atl` OAuth | Resolving `NX-1234` to a numeric issue id | `atl auth login` — Tempo's API takes an issue id, not a key |

`/tempo setup` resolves the token in this order:

1. **Reuse Claude Code's** existing token and Jira account id, if present and
   confirmed. pi still writes its own file, so it can be rotated or disabled
   independently.
2. **`TEMPO_API_TOKEN` / `JIRA_ACCOUNT_ID`** environment variables, which keep
   the secret out of the terminal.
3. **Prompt**, as a last resort. The token is visible while typing.

The token is verified against Tempo before saving. A rejected token is never
written; a token that could not be checked (offline, API error) is saved only
after you confirm, so a working credential is not discarded over a network
blip.

The config is written owner-only (`0600`) to
`config.json` in the selected tracking directory (by default
`~/.pi/agent/tempo-tracking/config.json`).

## Previewing before it posts

```text
/tempo preview
```

shows what today would book, per ticket:

```text
Would post for 2026-02-18 (still open):
  NX-1234           45m (from 43m)
  total             45m
  NX-9               3m  withheld, under the 5m minimum
  12m belongs to another agent

Tickets are not checked against Jira in this preview.
```

It needs no credentials — only posting does — so it works before `/tempo setup`.
Ticket keys are not validated against Jira here, because that costs a network
round trip per key. Jira validation is planned for reconciliation.

## Commands

The settings panel is the main configuration interface. Direct commands are
available below; dry run is changed through the panel only. When the panel is
unavailable, interactive sessions offer a command menu; non-interactive sessions
show status.

```text
/tempo config            open the settings panel (same as bare /tempo)
/tempo storage           choose a storage directory (blank restores Pi default)
/tempo fallback          set a personal fallback issue (blank clears it)
/tempo status            show today's tracked attention and config state
/tempo preview           show what would be posted to Tempo today
/tempo setup             configure the Tempo token (see Credentials)
/tempo ticket [NX-1234]  book this session to a ticket; omit the key to be asked
/tempo clear             drop the override, back to automatic detection
/tempo on | off          enable or disable tracking
/tempo reconcile         post tracked time to Tempo now (not available yet)
```

## Ticket detection

Priority order: session override, ticket-acting `atl`/`gh` command, git branch,
nearest `.tempo-ticket` file, personal fallback ticket. Commands with global
flags, such as `atl --context prod jira issue view NX-1234`, are recognized.
Preview applies this order locally; Jira validation and posting remain unimplemented.

Customer-visible `ESD-*` tickets are excluded at every resolution tier,
including overrides and fallback. Resolution continues to the next eligible
candidate; blocked keys never appear as planned worklogs.

## Unattended sessions

Launch unattended Pi sessions with `TEMPO_HEADLESS=1` to mark prompts, question
answers and user-bash events as non-human attention. Tool evidence is retained.
This supplements Pi's existing input-source and execution-mode checks.

## Privacy

The ledger records only a timestamp, source, session id, event kind, directory,
a headless flag and an optional ticket key. Prompt text, command text, tool
output and file contents are never written, and a test asserts no classifier
can copy them in.

## Development

```bash
npm test
```

Requires Node 22.18+ (native TypeScript type stripping; no build step).
