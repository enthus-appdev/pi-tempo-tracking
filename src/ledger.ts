/**
 * Ledger schema and IO.
 *
 * The ledger is an append-only JSONL file, one bounded line per recorded
 * event. Capture runs inside pi's event handlers, so every write here is
 * fail-open: losing a line is acceptable, breaking a developer's session is
 * not.
 */

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { readFile } from "node:fs/promises";

/** Event kinds the accounting layer understands. */
export const EVENT_KINDS = ["prompt", "answer", "tool", "session-start", "override"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Which agent produced an event. Absent in legacy Claude Code ledgers. */
export type EventSource = "pi" | "claude" | "codex";

export interface LedgerEvent {
  ts: number;
  sid: string;
  /** Kept as a loose string so a ledger written by a newer version parses. */
  kind: string;
  source?: EventSource;
  dir?: string;
  ticketHint?: string;
  /** Override target; explicit null means "clear the override". */
  ticket?: string | null;
  /** Headless: the interaction was not a human at a terminal. */
  hl?: boolean;
}

/**
 * Session ids are interpolated into log lines and compared as map keys, and
 * historically were passed to child processes, so they are restricted to a
 * shell- and path-safe alphabet rather than trusted as-is.
 */
const SID_RE = /^[a-zA-Z0-9_-]+$/;

export function isValidSid(sid: unknown): sid is string {
  return typeof sid === "string" && sid.length > 0 && SID_RE.test(sid);
}

/**
 * Namespace a pi session UUID.
 *
 * Pi and Claude Code write separate ledgers, but the arbitration step merges
 * them into one timeline. Prefixing removes any chance that a session id from
 * one tool collides with the other's and silently merges two developers'
 * worth of attention into a single window.
 */
export function piSessionId(uuid: unknown): string | null {
  if (typeof uuid !== "string") return null;
  const trimmed = uuid.trim();
  if (!isValidSid(trimmed)) return null;
  return trimmed.startsWith("pi-") ? trimmed : `pi-${trimmed}`;
}

function isEventSource(value: unknown): value is EventSource {
  return value === "pi" || value === "claude" || value === "codex";
}

/**
 * Parse a JSONL ledger.
 *
 * Malformed, truncated or wrong-shape lines are dropped rather than throwing:
 * a single torn write (the process died mid-append) must not cost a whole
 * day's tracking. `fallbackSource` tags events from ledgers written before
 * `source` existed — Claude Code's ledger predates it.
 */
export function parseLedger(text: string, fallbackSource: EventSource): LedgerEvent[] {
  const out: LedgerEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    if (!Number.isFinite(e.ts) || !isValidSid(e.sid) || typeof e.kind !== "string") continue;

    const event: LedgerEvent = {
      ts: e.ts as number,
      sid: e.sid,
      kind: e.kind,
      // Upstream stores Claude and Codex together, distinguished by client.
      source: isEventSource(e.source) ? e.source
        : e.client === "Codex" ? "codex"
        : e.client === "Claude Code" ? "claude" : fallbackSource,
    };
    if (typeof e.dir === "string") event.dir = e.dir;
    if (typeof e.ticketHint === "string") event.ticketHint = e.ticketHint;
    if (typeof e.ticket === "string" || e.ticket === null) event.ticket = e.ticket as string | null;
    if (e.hl === true) event.hl = true;
    out.push(event);
  }
  return out;
}

/** Read and parse a ledger file; a missing file is an empty day, not an error. */
export function readLedger(file: string, fallbackSource: EventSource): LedgerEvent[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return parseLedger(text, fallbackSource);
}

/** Async display reads leave ordered capture writes independent of rendering. */
export async function readLedgerAsync(file: string, fallbackSource: EventSource, signal?: AbortSignal): Promise<LedgerEvent[]> {
  try {
    return parseLedger(await readFile(file, { encoding: "utf8", signal }), fallbackSource);
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}

/**
 * Append one event. Returns whether it was persisted.
 *
 * Never throws: callers are pi event handlers, where an exception would
 * surface as a broken tool call or a failed prompt.
 */
export function appendEvent(file: string, event: LedgerEvent): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(event)}\n`);
    return true;
  } catch {
    return false;
  }
}
