import type { TempoSettings } from "./config.ts";
import type { LedgerEvent } from "./ledger.ts";
import { buildPreview, resolveTicket, type ResolveDeps } from "./preview.ts";
import { dropHeadlessAttention, formatDuration, sessionEvidence, sessionKey } from "./timeline.ts";

/** Today's measured Pi time for the current ticket, before posting rounding. */
export function tempoFooter(events: LedgerEvent[], config: TempoSettings, deps: ResolveDeps,
  sessionId: string, cwd: string, day: string): string {
  const evidence = sessionEvidence(dropHeadlessAttention(events)).get(sessionKey("pi", sessionId));
  const ticket = resolveTicket(evidence ?? { override: null, hint: null, dir: cwd }, config, deps);
  const preview = buildPreview(events, config, deps, { day, dayFinal: false });
  const seconds = ticket
    ? preview.entries.find((entry) => entry.ticket === ticket)?.rawSeconds ?? 0
    : preview.unresolvedSeconds;
  return `⏱️ ${ticket ?? "Unassigned"} ${formatDuration(seconds)}`;
}
