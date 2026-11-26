import type { TempoSettings } from "./config.ts";
import type { LedgerEvent } from "./ledger.ts";
import { resolveTicket, type ResolveDeps } from "./preview.ts";
import { attentionWindows, DEFAULTS, dropHeadlessAttention, formatDuration, secondsPerSession, sessionEvidence, sessionKey } from "./timeline.ts";

export interface AsyncResolveDeps {
  branchTicket: (dir: string, signal?: AbortSignal) => Promise<string | null>;
  ticketFile: (dir: string, signal?: AbortSignal) => Promise<string | null>;
}

function prepareFooter(events: LedgerEvent[], config: TempoSettings, sessionId: string, cwd: string) {
  const counted = dropHeadlessAttention(events);
  const evidence = sessionEvidence(counted);
  const current = evidence.get(sessionKey("pi", sessionId)) ?? { override: null, hint: null, dir: cwd };
  const sessions = secondsPerSession(attentionWindows(counted, {
    bridgeMinutes: config.bridge_minutes ?? DEFAULTS.bridgeMinutes,
    tailMinutes: config.tail_minutes ?? DEFAULTS.tailMinutes,
  })).filter((session) => session.source === "pi");
  return { evidence, current, sessions };
}

function renderFooter(prepared: ReturnType<typeof prepareFooter>, config: TempoSettings, deps: ResolveDeps): string {
  const ticket = resolveTicket(prepared.current, config, deps);
  let seconds = 0;
  for (const session of prepared.sessions) {
    const resolved = resolveTicket(prepared.evidence.get(sessionKey(session.source, session.sid)), config, deps);
    if (resolved === ticket) seconds += session.seconds;
  }
  return `⏱️ ${ticket ?? "Unassigned"} ${formatDuration(seconds)}`;
}

/** Resolve only the evidence the footer needs, without synchronous I/O. */
export async function tempoFooterAsync(events: LedgerEvent[], config: TempoSettings, deps: AsyncResolveDeps,
  sessionId: string, cwd: string, _day: string, signal?: AbortSignal): Promise<string> {
  const prepared = prepareFooter(events, config, sessionId, cwd);
  const required = [prepared.current];
  for (const session of prepared.sessions) {
    required.push(prepared.evidence.get(sessionKey(session.source, session.sid))!);
  }
  const branches = new Map<string, string | null>();
  const markers = new Map<string, string | null>();
  const resolved: ResolveDeps = {
    branchTicket: (dir) => branches.get(dir) ?? null,
    ticketFile: (dir) => markers.get(dir) ?? null,
  };
  for (const entry of required) {
    signal?.throwIfAborted();
    // Explicit evidence wins without reading directories. Fallback must wait.
    if (resolveTicket(entry, {}, { branchTicket: () => null, ticketFile: () => null }) || !entry.dir) continue;
    if (!branches.has(entry.dir)) branches.set(entry.dir, await deps.branchTicket(entry.dir, signal));
    if (resolveTicket(entry, {}, { ...resolved, ticketFile: () => null })) continue;
    if (!markers.has(entry.dir)) markers.set(entry.dir, await deps.ticketFile(entry.dir, signal));
  }
  signal?.throwIfAborted();
  return renderFooter(prepared, config, resolved);
}

/** Today's measured Pi time for the current ticket, before posting rounding. */
export function tempoFooter(events: LedgerEvent[], config: TempoSettings, deps: ResolveDeps,
  sessionId: string, cwd: string, _day: string): string {
  return renderFooter(prepareFooter(events, config, sessionId, cwd), config, deps);
}
