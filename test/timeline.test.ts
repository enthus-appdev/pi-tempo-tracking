import { test } from "node:test";
import assert from "node:assert/strict";

import type { EventSource, LedgerEvent } from "../src/ledger.ts";
import {
  attentionWindows,
  dropHeadlessAttention,
  formatDuration,
  secondsPerSession,
  sessionEvidence,
  sessionKey,
  ticketSeconds,
  totalAttentionSeconds,
} from "../src/timeline.ts";

const OPTS = { bridgeMinutes: 15, tailMinutes: 5 };
const T0 = 1_700_000_000;
const min = (n: number) => n * 60;

function ev(
  kind: string,
  atMinutes: number,
  source: EventSource,
  sid: string,
  extra: Partial<LedgerEvent> = {},
): LedgerEvent {
  return { ts: T0 + min(atMinutes), sid, kind, source, ...extra };
}

test("a lone interaction gets the tail, not unbounded time", () => {
  const windows = attentionWindows([ev("prompt", 0, "pi", "a")], OPTS);
  assert.equal(totalAttentionSeconds(windows), min(5));
});

test("a gap within the bridge counts in full", () => {
  const windows = attentionWindows(
    [ev("prompt", 0, "pi", "a"), ev("prompt", 10, "pi", "a")],
    OPTS,
  );
  // 0->10 bridged, then the last interaction gets a 5m tail.
  assert.equal(totalAttentionSeconds(windows), min(15));
});

test("a gap beyond the bridge is cut to the tail", () => {
  const windows = attentionWindows(
    [ev("prompt", 0, "pi", "a"), ev("prompt", 45, "pi", "a")],
    OPTS,
  );
  assert.equal(totalAttentionSeconds(windows), min(10));
});

test("tool events never create or extend time", () => {
  const withTools = attentionWindows(
    [ev("prompt", 0, "pi", "a"), ev("tool", 3, "pi", "a"), ev("tool", 60, "pi", "a")],
    OPTS,
  );
  assert.equal(totalAttentionSeconds(withTools), min(5));
});

test("session start is not attention", () => {
  assert.equal(attentionWindows([ev("session-start", 0, "pi", "a")], OPTS).length, 0);
});

test("an answered question is attention", () => {
  const windows = attentionWindows(
    [ev("prompt", 0, "pi", "a"), ev("answer", 10, "pi", "a")],
    OPTS,
  );
  assert.equal(totalAttentionSeconds(windows), min(15));
});

// --- the cross-agent invariant ---

test("alternating agents do not double-book the same interval", () => {
  const events = [
    ev("prompt", 0, "claude", "c1"),
    ev("prompt", 5, "pi", "p1"),
    ev("prompt", 12, "pi", "p1"),
  ];
  const windows = attentionWindows(events, OPTS);
  const perSession = secondsPerSession(windows);

  const claude = perSession.find((s) => s.source === "claude");
  const pi = perSession.find((s) => s.source === "pi");

  // 0->5 belongs to Claude, 5->12 to pi, plus pi's 5m tail.
  assert.equal(claude?.seconds, min(5));
  assert.equal(pi?.seconds, min(12));
  // Naive per-ledger accounting would bill 5+5 for Claude and 12 for pi.
  assert.equal(totalAttentionSeconds(windows), min(17));
});

test("combined source totals never exceed the merged timeline", () => {
  const events = [
    ev("prompt", 0, "claude", "c1"),
    ev("prompt", 2, "pi", "p1"),
    ev("prompt", 4, "claude", "c1"),
    ev("prompt", 6, "pi", "p1"),
    ev("prompt", 30, "claude", "c1"),
  ];
  const windows = attentionWindows(events, OPTS);
  const summed = secondsPerSession(windows).reduce((n, s) => n + s.seconds, 0);
  assert.equal(summed, totalAttentionSeconds(windows));
});

test("a window is owned by the interaction that opened it", () => {
  const windows = attentionWindows(
    [ev("prompt", 0, "claude", "c1"), ev("prompt", 5, "pi", "p1")],
    OPTS,
  );
  assert.equal(windows[0].source, "claude");
  assert.equal(windows[1].source, "pi");
});

test("identical session ids across sources stay separate", () => {
  const events = [ev("prompt", 0, "claude", "same"), ev("prompt", 5, "pi", "same")];
  const perSession = secondsPerSession(attentionWindows(events, OPTS));
  assert.equal(perSession.length, 2);
  assert.deepEqual(perSession.map((s) => s.source).sort(), ["claude", "pi"]);
});

test("concurrent sessions in one source stay bounded", () => {
  const events = [
    ev("prompt", 0, "pi", "a"),
    ev("prompt", 1, "pi", "b"),
    ev("prompt", 2, "pi", "a"),
  ];
  const windows = attentionWindows(events, OPTS);
  assert.equal(totalAttentionSeconds(windows), min(7));
});

// --- headless suppression ---

test("headless-only sessions mint no time but keep their evidence", () => {
  const events = [
    ev("prompt", 0, "pi", "bot", { hl: true }),
    ev("tool", 1, "pi", "bot", { dir: "/repo", ticketHint: "NX-9" }),
  ];
  const kept = dropHeadlessAttention(events);

  assert.equal(kept.filter((e) => e.kind === "prompt").length, 0);
  assert.equal(kept.filter((e) => e.kind === "tool").length, 1);
  assert.equal(totalAttentionSeconds(attentionWindows(kept, OPTS)), 0);
});

test("sandbox temp directories are treated as automation", () => {
  const events = [ev("prompt", 0, "pi", "bot", { dir: "/tmp/council-run" })];
  assert.equal(dropHeadlessAttention(events).length, 0);
});

test("one human interaction keeps the whole session", () => {
  const events = [
    ev("prompt", 0, "pi", "a", { dir: "/repo" }),
    ev("prompt", 1, "pi", "a", { hl: true }),
  ];
  assert.equal(dropHeadlessAttention(events).length, 2);
});

test("a headless session between human turns does not break the bridge", () => {
  const events = [
    ev("prompt", 0, "pi", "human", { dir: "/repo" }),
    ev("prompt", 5, "pi", "bot", { hl: true }),
    ev("prompt", 10, "pi", "human", { dir: "/repo" }),
  ];
  const windows = attentionWindows(dropHeadlessAttention(events), OPTS);
  // The human's 0->10 gap stays bridged instead of being split at minute 5.
  assert.equal(totalAttentionSeconds(windows), min(15));
});

// --- evidence and ticket folding ---

test("evidence takes the latest signal per session", () => {
  const events = [
    ev("tool", 0, "pi", "a", { dir: "/repo/one" }),
    ev("tool", 1, "pi", "a", { dir: "/repo/two", ticketHint: "NX-1" }),
    ev("override", 2, "pi", "a", { ticket: "NX-2" }),
  ];
  const evidence = sessionEvidence(events).get(sessionKey("pi", "a"));
  assert.equal(evidence?.dir, "/repo/two");
  assert.equal(evidence?.hint, "NX-1");
  assert.equal(evidence?.override, "NX-2");
});

test("a null override clears back to automatic detection", () => {
  const events = [
    ev("override", 0, "pi", "a", { ticket: "NX-2" }),
    ev("override", 1, "pi", "a", { ticket: null }),
  ];
  assert.equal(sessionEvidence(events).get(sessionKey("pi", "a"))?.override, null);
});

test("evidence is not shared between sources", () => {
  const events = [
    ev("override", 0, "claude", "same", { ticket: "NX-1" }),
    ev("tool", 1, "pi", "same", { dir: "/repo" }),
  ];
  const evidence = sessionEvidence(events);
  assert.equal(evidence.get(sessionKey("pi", "same"))?.override, null);
  assert.equal(evidence.get(sessionKey("claude", "same"))?.override, "NX-1");
});

test("ticket totals stay split by source", () => {
  const perSession = [
    { source: "pi" as const, sid: "p1", seconds: 600 },
    { source: "claude" as const, sid: "c1", seconds: 300 },
  ];
  const totals = ticketSeconds(perSession, () => "NX-1");
  assert.equal(totals.length, 2);
  assert.equal(totals.find((t) => t.source === "pi")?.seconds, 600);
  assert.equal(totals.find((t) => t.source === "claude")?.seconds, 300);
});

test("sessions in one source sharing a ticket are merged", () => {
  const perSession = [
    { source: "pi" as const, sid: "p1", seconds: 600 },
    { source: "pi" as const, sid: "p2", seconds: 300 },
  ];
  const totals = ticketSeconds(perSession, () => "NX-1");
  assert.deepEqual(totals, [{ source: "pi", ticket: "NX-1", seconds: 900 }]);
});

test("unresolvable sessions are dropped, not guessed", () => {
  const perSession = [{ source: "pi" as const, sid: "p1", seconds: 600 }];
  assert.deepEqual(ticketSeconds(perSession, () => null), []);
});

test("formatDuration renders hours and minutes", () => {
  assert.equal(formatDuration(min(45)), "45m");
  assert.equal(formatDuration(min(90)), "1h 30m");
  assert.equal(formatDuration(0), "0m");
});
