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

See [`docs/DESIGN.md`](docs/DESIGN.md) for the full design, including how pi and
Claude Code are arbitrated on one timeline so they cannot double-book the same
interval.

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

Tracking data is written to `~/.pi/agent/tempo-tracking/` (honouring
`PI_CODING_AGENT_DIR`), kept separate from Claude Code's own ledger.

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
`~/.pi/agent/tempo-tracking/config.json`.

## Dry run

A new install starts with `dry_run: true`. The reconciler still computes what
it would book and writes the plan to `state/<day>.plan.json`, but posts
nothing.

It exists because worklogs are a system of record — they feed reporting, and
unwinding a bad day means deleting worklogs by hand. Attention accounting is
heuristic (bridge and tail windows, rounding, ticket detection), so it is worth
seeing a day's computed plan before it becomes real time.

When the numbers look right:

```text
/tempo dry-run off
```

## Commands

```text
/tempo status            show today's tracked attention and config state
/tempo setup             configure the Tempo token (see Credentials)
/tempo ticket NX-1234    book this session to a specific ticket
/tempo clear             drop the override, back to automatic detection
/tempo dry-run [on|off]  show or change whether worklogs are actually posted
/tempo on | off          enable or disable tracking
/tempo run               not available yet (reconciler pending)
```

## Ticket detection

Planned priority order: session override, git branch, ticket-acting `atl`/`gh`
command, nearest `.tempo-ticket` file, personal fallback ticket.

Only the first and third are captured today — `/tempo ticket` overrides and
ticket keys seen in ticket-acting commands are written to the ledger as
evidence. Branch inspection, `.tempo-ticket` lookup and fallback selection all
happen during reconciliation, which is not implemented yet.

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
