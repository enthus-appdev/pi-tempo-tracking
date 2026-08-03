/**
 * Rendering for `/tempo status`.
 *
 * Pure: takes already-loaded events and returns display lines, so the output
 * is testable without a session, a ledger file or a Tempo token.
 */

import type { EventSource, LedgerEvent } from "./ledger.ts";
import {
  attentionWindows,
  dropHeadlessAttention,
  formatDuration,
  secondsPerSession,
  sessionEvidence,
  sessionKey,
  totalAttentionSeconds,
  type WindowOptions,
  DEFAULTS,
} from "./timeline.ts";

export interface StatusOptions {
  day: string;
  disabled?: boolean;
  windowOptions?: WindowOptions;
  /** Which source's sessions to detail; others only contribute to the total. */
  source?: EventSource;
}

/** Short, stable session label for display. */
function shortSid(sid: string): string {
  const bare = sid.startsWith("pi-") ? sid.slice(3) : sid;
  return bare.slice(0, 8);
}

export function renderStatus(events: LedgerEvent[], options: StatusOptions): string[] {
  if (options.disabled) return ["Tempo tracking: DISABLED (/tempo on to enable)"];

  const source = options.source ?? "pi";
  const windowOptions = options.windowOptions ?? DEFAULTS;

  const counted = dropHeadlessAttention(events);
  const windows = attentionWindows(counted, windowOptions);
  const perSession = secondsPerSession(windows);
  const evidence = sessionEvidence(counted);

  const lines: string[] = [`Today (${options.day}) — attention time per session:`];

  const mine = perSession
    .filter((s) => s.source === source)
    .sort((a, b) => b.seconds - a.seconds);

  if (mine.length === 0) {
    lines.push("  (no tracked attention yet)");
  } else {
    for (const session of mine) {
      const e = evidence.get(sessionKey(session.source, session.sid));
      const hint = e?.override ? `override ${e.override}` : e?.dir || "?";
      lines.push(`  ${shortSid(session.sid).padEnd(8)}  ${formatDuration(session.seconds).padStart(7)}  ${hint}`);
    }
  }

  const mineTotal = mine.reduce((n, s) => n + s.seconds, 0);
  const allTotal = totalAttentionSeconds(windows);

  lines.push(`  ${"total".padEnd(8)}  ${formatDuration(mineTotal).padStart(7)}`);

  // Surfacing the combined figure makes the cross-agent arbitration visible:
  // time attributed elsewhere is not missing, it belongs to the other agent.
  if (allTotal !== mineTotal) {
    const other = allTotal - mineTotal;
    lines.push(`  (plus ${formatDuration(other)} attributed to other agents; ${formatDuration(allTotal)} total)`);
  }

  return lines;
}
