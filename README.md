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

```bash
pi install git:github.com/enthus-appdev/pi-tempo-tracking
```

Then reload pi (`/reload`). Tracking data is written to
`~/.pi/agent/tempo-tracking/` (honouring `PI_CODING_AGENT_DIR`), kept separate
from Claude Code's own ledger.

## Commands

```text
/tempo status            show today's tracked attention
/tempo ticket NX-1234    book this session to a specific ticket
/tempo clear             drop the override, back to automatic detection
/tempo on | off          enable or disable tracking
/tempo run               not available yet (reconciler pending)
```

## Ticket detection

In priority order: session override, git branch, ticket-acting `atl`/`gh`
command, nearest `.tempo-ticket` file, personal fallback ticket.

## Privacy

The ledger records only a timestamp, source, session id, event kind, directory
and an optional ticket key. Prompt text, command text, tool output and file
contents are never written.

## Development

```bash
npm test
```

Requires Node 22.18+ (native TypeScript type stripping; no build step).
