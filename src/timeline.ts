/**
 * Attention accounting, shared across agents.
 *
 * Core invariant: time exists only *between user interactions*. Tool events
 * carry ticket evidence but never create or extend time. That keeps a day's
 * total bounded by the hours a human was actually engaged, no matter how many
 * agent turns run unattended.
 *
 * Cross-agent invariant: pi and Claude Code keep separate ledgers and separate
 * worklogs, but their attention must be arbitrated on ONE merged timeline.
 * Reconciling each ledger independently would let both claim the same
 * wall-clock interval whenever a developer alternates between the two tools.
 * Every function here therefore takes events from all sources at once and
 * only splits them apart after the windows are fixed.
 */

import type { EventSource, LedgerEvent } from "./ledger.ts";
import { isAutomationDir } from "./classify.ts";

export interface WindowOptions {
  bridgeMinutes: number;
  tailMinutes: number;
}

export const DEFAULTS: WindowOptions = { bridgeMinutes: 15, tailMinutes: 5 };

/** Only these kinds represent a human interaction. */
const ATTENTION_KINDS = new Set(["prompt", "answer"]);

export function isAttention(event: LedgerEvent): boolean {
  return ATTENTION_KINDS.has(event.kind);
}

function sourceOf(event: LedgerEvent): EventSource {
  return event.source ?? "claude";
}

/**
 * Identity of the conversation an event belongs to.
 *
 * Keyed by source *and* session id: the two agents mint ids independently, so
 * source alone is what guarantees one tool's session can never absorb the
 * other's attention.
 */
export function sessionKey(source: EventSource, sid: string): string {
  return `${source}\u0000${sid}`;
}

export function keyOf(event: LedgerEvent): string {
  return sessionKey(sourceOf(event), event.sid);
}

export function splitKey(key: string): { source: EventSource; sid: string } {
  const [source, sid] = key.split("\u0000");
  return { source: source as EventSource, sid };
}

/**
 * Remove attention from sessions where no human was ever present.
 *
 * A session qualifies as human if it has at least one interaction that was
 * neither flagged headless at capture nor raised from a sandbox temp
 * directory. Tool events always survive: they are evidence, not time, and are
 * still useful for resolving a ticket.
 *
 * Dropping these events (rather than merely ignoring them) also matters for
 * bridging: a headless prompt sitting between two human interactions would
 * otherwise cut a legitimate thinking gap in half.
 */
export function dropHeadlessAttention(events: LedgerEvent[]): LedgerEvent[] {
  const human = new Set<string>();
  for (const event of events) {
    if (isAttention(event) && !event.hl && !isAutomationDir(event.dir)) {
      human.add(keyOf(event));
    }
  }
  return events.filter((event) => !isAttention(event) || human.has(keyOf(event)));
}

export interface AttentionWindow {
  start: number;
  end: number;
  sid: string;
  source: EventSource;
}

/**
 * Non-overlapping attention windows over a merged, multi-source timeline.
 *
 * Each window is owned by the interaction that opened it (forward fill) and
 * closes at the next interaction from *any* source. A gap shorter than the
 * bridge is thinking/reading time and counts in full; a longer gap closes the
 * window `tailMinutes` after the interaction.
 *
 * Because the next interaction closes the window regardless of which agent
 * produced it, switching tools transfers ownership instead of duplicating
 * time.
 */
export function attentionWindows(
  events: LedgerEvent[],
  options: WindowOptions = DEFAULTS,
): AttentionWindow[] {
  const interactions = events.filter(isAttention).slice().sort((a, b) => a.ts - b.ts);
  const bridge = options.bridgeMinutes * 60;
  const tail = options.tailMinutes * 60;

  return interactions.map((current, i) => {
    const next = interactions[i + 1];
    const end = next && next.ts - current.ts <= bridge ? next.ts : current.ts + tail;
    return { start: current.ts, end, sid: current.sid, source: sourceOf(current) };
  });
}

export interface SessionSeconds {
  source: EventSource;
  sid: string;
  seconds: number;
}

/** Total attention seconds per (source, session). */
export function secondsPerSession(windows: AttentionWindow[]): SessionSeconds[] {
  const totals = new Map<string, number>();
  for (const window of windows) {
    const key = sessionKey(window.source, window.sid);
    totals.set(key, (totals.get(key) ?? 0) + (window.end - window.start));
  }
  return [...totals].map(([key, seconds]) => ({ ...splitKey(key), seconds }));
}

export interface Evidence {
  override: string | null;
  dir: string | null;
  hint: string | null;
}

/**
 * Latest override, directory and ticket hint per (source, session).
 *
 * Processed in event-time order so the most recent signal wins. An override
 * carrying an explicit null is a deliberate clear (`/tempo clear`), returning
 * the session to automatic detection.
 */
export function sessionEvidence(events: LedgerEvent[]): Map<string, Evidence> {
  const out = new Map<string, Evidence>();
  for (const event of events.slice().sort((a, b) => a.ts - b.ts)) {
    const key = keyOf(event);
    let evidence = out.get(key);
    if (!evidence) {
      evidence = { override: null, dir: null, hint: null };
      out.set(key, evidence);
    }
    if (event.kind === "override") evidence.override = event.ticket ?? null;
    if (event.dir) evidence.dir = event.dir;
    if (event.ticketHint) evidence.hint = event.ticketHint;
  }
  return out;
}

export interface TicketTotal {
  source: EventSource;
  ticket: string;
  seconds: number;
}

/**
 * Fold session totals into per-(source, ticket) totals.
 *
 * `resolve` maps a session to its ticket and returns null when nothing could
 * be resolved; that session's time is dropped rather than guessed onto an
 * unrelated ticket. Totals stay split by source so each agent posts its own
 * worklog with its own description.
 */
export function ticketSeconds(
  perSession: SessionSeconds[],
  resolve: (session: SessionSeconds) => string | null,
): TicketTotal[] {
  const totals = new Map<string, number>();
  for (const session of perSession) {
    const ticket = resolve(session);
    if (!ticket) continue;
    const key = sessionKey(session.source, ticket);
    totals.set(key, (totals.get(key) ?? 0) + session.seconds);
  }
  return [...totals].map(([key, seconds]) => {
    const { source, sid } = splitKey(key);
    return { source, ticket: sid, seconds };
  });
}

/** Total attention on the merged timeline; the ceiling for all sources combined. */
export function totalAttentionSeconds(windows: AttentionWindow[]): number {
  return windows.reduce((sum, w) => sum + (w.end - w.start), 0);
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
