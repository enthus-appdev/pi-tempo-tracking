# Upstream migration (2026-09-24)

Compared `environment-setup/scripts/tempo-tracking` from the original v2
implementation (`b13bd97`) through upstream HEAD `a3ed696`, including Codex
support (`6e6081a`). The source repository is unchanged.

## Ported

- Recognize `atl` global flags before ticket-acting subcommands, including
  `--context prod`, equals syntax and repeated spaces. List/search remain
  excluded as ticket evidence.
- Honor `TEMPO_HEADLESS=1` for every Pi attention path while retaining tool
  and session-start evidence.
- Prefer explicit command hints over branch tickets, after session overrides.
- Exclude customer-visible ESD tickets from all preview resolution candidates
  and personal fallbacks, including end-of-day sliver folding.
- Recognize `client: "Codex"` in the shared upstream ledger as a separate
  source. Explicit source fields take precedence; legacy events remain Claude.
  All sources still share one attention timeline.

## Not copied literally

- Codex rollout child-thread filtering belongs in upstream hook capture.
  Pi uses native input origins and execution modes instead of Codex transcript
  paths; upstream already suppresses these child prompts before writing them.
- Upstream's no-config capture gate is not adopted: this extension deliberately
  supports credential-free capture and preview before `/tempo setup`.
- Status already filtered headless attention before this migration.
- Codex hook installation and launchd deployment belong to environment-setup,
  not this native extension package.

## Requirements for future reconciliation

This package still has no Jira resolver, Tempo writer, bucket filler or
scheduler. Do not mistake this migration for enabling posting.

When those are implemented, preserve the upstream fixes:

- Every Jira lookup and Zeit-Bucket read/write must use
  `atl --context prod jira ...`, not the shared default (which may be sandbox).
- Block ESD again at the final POST/PUT boundary, not only during resolution.
- Describe contributing clients accurately. Pi's design keeps source worklogs
  separate; upstream combines Claude/Codex client names on shared worklogs.
- Coordinate reconciliation across sources rather than running independent
  writers that can double-book the same attention interval.

`docs/DESIGN.md` is the original proposal, not an implementation status report;
its branch-before-hint priority is superseded by this migration.
