# pi-tempo-tracking

Native [pi](https://pi.dev) extension that books Tempo worklogs from the time you
actually spend interacting with pi.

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

Tracking data defaults to `~/.pi/agent/tempo-tracking/` (honouring
`PI_CODING_AGENT_DIR`), kept separate from Claude Code's own ledger.

### Storage directory

Open `/tempo` and select **Storage directory** to change it, or run
`/tempo storage` to open the same input dialog directly. The settings panel
shows the current directory, even before credentials are configured.

No custom setting (or submitting a blank input) means Pi's default storage.
Cancel leaves the current selection unchanged. Absolute paths and `~/...` are
accepted; relative paths are rejected to avoid session-dependent locations.
The selection persists in `storage.json` under Pi's default tracking root and
takes effect immediately, without a restart or environment variable.
The directory holds `config.json`, `ledger/`, state and the `.disabled` marker:
**both reads and writes** use it. There is no automatic upstream fallback.
Changing the directory does not copy existing data or credentials; run
`/tempo setup` for a new directory.
Use a dedicated directory rather than another tracker's live storage to avoid
sharing credentials, controls or incompatible reconciliation state.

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
round trip per key; the reconciler does validate them.

## Dry run

Tracking is **live by default**. If you would rather compute without posting
for a while, switch **Dry run** on in `/tempo`.

The reconciler then still works out what it would book and records it in
`state/<day>.preview.json`, but posts nothing.

## Commands

Run `/tempo` on its own to open the settings panel: storage directory,
tracking on/off, dry run on/off, and the session's ticket. Dry run
can only be changed there; tracking and the ticket also have direct commands.
Outside an interactive terminal the panel falls back to a menu of the commands
below.

```text
/tempo config            open the settings panel (same as bare /tempo)
/tempo storage           choose a storage directory (blank restores Pi default)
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

## Upstream compatibility

Events in the selected storage can carry upstream Claude Code/Codex `client`
fields; these are recognized without overriding an explicit `source`.
Upstream directories are never read automatically for attention. Claude's
config is still offered as an explicitly confirmed credential seed during setup.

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
