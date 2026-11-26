/**
 * What would be posted, without posting it.
 *
 * This is the read-only half of reconciliation: attention is arbitrated across
 * agents, resolved to tickets, and reduced to per-ticket totals under the
 * configured minimum and rounding. The reconciler will reuse exactly these
 * functions and add Jira validation plus the Tempo write.
 *
 * One deliberate difference from a real reconcile: candidate tickets are NOT
 * validated against Jira here. Validation costs a network round trip per key,
 * which is too slow for an interactive preview, so a resolved key may still
 * turn out not to exist. Entries are therefore reported as unverified.
 */

import { isPersonalFallback, type TempoSettings } from "./config.ts";
import type { EventSource, LedgerEvent } from "./ledger.ts";
import { isNeverAutologTicket } from "./tickets.ts";
import {
  attentionWindows,
  dropHeadlessAttention,
  secondsPerSession,
  sessionEvidence,
  sessionKey,
  formatDuration,
  DEFAULTS,
  type Evidence,
} from "./timeline.ts";

const TICKET_RE = /^[A-Z]+-\d+$/;

export interface ResolveDeps {
  branchTicket: (dir: string) => string | null;
  ticketFile: (dir: string) => string | null;
}

/**
 * Resolve one session's ticket from its evidence.
 *
 * Priority: explicit override, then a ticket-acting command, then the branch,
 * then a `.tempo-ticket` marker, then the personal fallback. The override wins
 * because it is the only signal the developer stated outright.
 */
export function resolveTicket(
  evidence: Evidence | undefined,
  config: Pick<TempoSettings, "fallback_ticket">,
  deps: ResolveDeps,
): string | null {
  const dir = evidence?.dir ?? null;
  const candidates = [
    () => evidence?.override ?? null,
    () => evidence?.hint ?? null,
    () => dir ? deps.branchTicket(dir) : null,
    () => dir ? deps.ticketFile(dir) : null,
  ];
  for (const lookup of candidates) {
    const candidate = lookup();
    if (candidate && TICKET_RE.test(candidate) && !isNeverAutologTicket(candidate)) return candidate;
  }
  return isPersonalFallback(config.fallback_ticket) ? config.fallback_ticket : null;
}

export type EntryState = "postable" | "below-minimum";

export interface PreviewEntry {
  ticket: string;
  /** Attention actually measured. */
  rawSeconds: number;
  /** What would be sent to Tempo, after rounding. Zero when withheld. */
  postSeconds: number;
  state: EntryState;
}

export interface Preview {
  day: string;
  entries: PreviewEntry[];
  /** Attention that resolved to no ticket and would simply be dropped. */
  unresolvedSeconds: number;
  /** Attention owned by another agent, shown so the day reconciles visually. */
  otherAgentSeconds: number;
  dayFinal: boolean;
}

export interface BuildPreviewOptions {
  day: string;
  /** A finished day folds sub-minimum slivers into the fallback. */
  dayFinal: boolean;
  source?: EventSource;
}

/**
 * Compute the preview for one day.
 *
 * `events` must contain every agent's events for the day: windows are
 * arbitrated on the merged timeline first, and only then narrowed to this
 * source's sessions. Passing one agent's ledger alone would over-report,
 * because nothing would close its windows when the developer switched tools.
 */
export function buildPreview(
  events: LedgerEvent[],
  config: TempoSettings,
  deps: ResolveDeps,
  options: BuildPreviewOptions,
): Preview {
  const source = options.source ?? "pi";
  const windowOptions = {
    bridgeMinutes: config.bridge_minutes ?? DEFAULTS.bridgeMinutes,
    tailMinutes: config.tail_minutes ?? DEFAULTS.tailMinutes,
  };

  const counted = dropHeadlessAttention(events);
  const windows = attentionWindows(counted, windowOptions);
  const perSession = secondsPerSession(windows);
  const evidence = sessionEvidence(counted);

  const mine = perSession.filter((session) => session.source === source);
  const otherAgentSeconds = perSession
    .filter((session) => session.source !== source)
    .reduce((sum, session) => sum + session.seconds, 0);

  const rawPerTicket = new Map<string, number>();
  let unresolvedSeconds = 0;
  for (const session of mine) {
    const ticket = resolveTicket(evidence.get(sessionKey(session.source, session.sid)), config, deps);
    if (!ticket) {
      unresolvedSeconds += session.seconds;
      continue;
    }
    rawPerTicket.set(ticket, (rawPerTicket.get(ticket) ?? 0) + session.seconds);
  }

  const minSeconds = config.min_duration_seconds;
  const roundSeconds = Math.max(1, config.round_to_minutes * 60);
  const fallback = isPersonalFallback(config.fallback_ticket) ? config.fallback_ticket : null;

  // Slivers are withheld while the day can still grow. Once it is final they
  // fold into the fallback so the time is conserved rather than littering
  // Tempo with one-minute worklogs.
  let folded = 0;
  const kept = new Map<string, number>();
  for (const [ticket, seconds] of rawPerTicket) {
    if (seconds >= minSeconds) {
      kept.set(ticket, seconds);
    } else if (options.dayFinal && fallback) {
      folded += seconds;
    }
  }
  if (folded > 0 && fallback) {
    kept.set(fallback, (kept.get(fallback) ?? 0) + folded);
  }

  const entries: PreviewEntry[] = [];
  // Union, not just resolved tickets: folded slivers land on the fallback,
  // which may have no session of its own and would otherwise vanish from the
  // preview while still being posted.
  for (const ticket of new Set([...rawPerTicket.keys(), ...kept.keys()])) {
    const keptSeconds = kept.get(ticket);
    if (keptSeconds === undefined) {
      entries.push({ ticket, rawSeconds: rawPerTicket.get(ticket) ?? 0, postSeconds: 0, state: "below-minimum" });
      continue;
    }
    const isFoldedFallback = options.dayFinal && ticket === fallback && folded > 0;
    if (keptSeconds < minSeconds && !isFoldedFallback) {
      entries.push({ ticket, rawSeconds: keptSeconds, postSeconds: 0, state: "below-minimum" });
      continue;
    }
    entries.push({
      ticket,
      rawSeconds: keptSeconds,
      postSeconds: Math.ceil(keptSeconds / roundSeconds) * roundSeconds,
      state: "postable",
    });
  }
  entries.sort((a, b) => b.postSeconds - a.postSeconds || a.ticket.localeCompare(b.ticket));

  return { day: options.day, entries, unresolvedSeconds, otherAgentSeconds, dayFinal: options.dayFinal };
}

/** Human-readable preview of what would be posted. */
export function renderPreview(preview: Preview, config: TempoSettings): string[] {
  const lines = [`Would post for ${preview.day}${preview.dayFinal ? "" : " (still open)"}:`];

  const postable = preview.entries.filter((e) => e.state === "postable");
  const withheld = preview.entries.filter((e) => e.state === "below-minimum");

  if (postable.length === 0) {
    lines.push("  (nothing would be posted)");
  } else {
    for (const entry of postable) {
      const rounded = entry.postSeconds !== entry.rawSeconds ? ` (from ${formatDuration(entry.rawSeconds)})` : "";
      lines.push(`  ${entry.ticket.padEnd(12)} ${formatDuration(entry.postSeconds).padStart(7)}${rounded}`);
    }
    const total = postable.reduce((sum, e) => sum + e.postSeconds, 0);
    lines.push(`  ${"total".padEnd(12)} ${formatDuration(total).padStart(7)}`);
  }

  for (const entry of withheld) {
    lines.push(
      `  ${entry.ticket.padEnd(12)} ${formatDuration(entry.rawSeconds).padStart(7)}  withheld, under the ${
        Math.round(config.min_duration_seconds / 60)
      }m minimum`,
    );
  }
  if (preview.unresolvedSeconds > 0) {
    lines.push(`  ${formatDuration(preview.unresolvedSeconds)} resolved to no ticket and would be dropped`);
  }
  if (preview.otherAgentSeconds > 0) {
    lines.push(`  ${formatDuration(preview.otherAgentSeconds)} belongs to another agent`);
  }

  lines.push("", "Tickets are not checked against Jira in this preview.");
  return lines;
}
