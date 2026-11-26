import { test } from "node:test";
import assert from "node:assert/strict";
import { tempoFooter, tempoFooterAsync } from "../src/footer.ts";
import { PI_DEFAULTS, type TempoSettings } from "../src/config.ts";
import type { LedgerEvent } from "../src/ledger.ts";
import { buildPreview, resolveTicket } from "../src/preview.ts";
import { dropHeadlessAttention, formatDuration, sessionEvidence, sessionKey } from "../src/timeline.ts";

const deps = { branchTicket: () => null, ticketFile: () => null };
const event = (sid: string, ts: number, extra = {}): LedgerEvent => ({ sid, ts, kind: "prompt", source: "pi", ...extra });
const footer = (events: LedgerEvent[], config: TempoSettings = PI_DEFAULTS) =>
  tempoFooter(events, config, deps, "current", "/repo", "2026-09-24");

test("footer totals measured time across sessions on the current ticket", () => {
  const events = [event("current", 1000, { ticketHint: "NX-42" }), event("second", 2000, { ticketHint: "NX-42" })];
  assert.equal(footer(events), "⏱️ NX-42 10m");
});

test("footer reports unassigned time without credentials", () => {
  assert.equal(footer([event("current", 1000)]), "⏱️ Unassigned 5m");
});

test("footer uses configured windows, not posting minimum or rounding", () => {
  assert.equal(footer([event("current", 1000, { ticketHint: "NX-42" })],
    { ...PI_DEFAULTS, tail_minutes: 2, round_to_minutes: 15 }), "⏱️ NX-42 2m");
});

test("footer excludes headless and other-agent attention", () => {
  assert.equal(footer([event("current", 1000, { hl: true }), event("other", 2000, { source: "claude" })]), "⏱️ Unassigned 0m");
});

test("footer resolves branch before any session activity", () => {
  assert.equal(tempoFooter([], PI_DEFAULTS, { ...deps, branchTicket: () => "NX-42" },
    "current", "/repo", "2026-09-24"), "⏱️ NX-42 0m");
});

test("async footer preserves pure accounting across sessions and sources", async () => {
  const events = [event("current", 1000, { dir: "/repo" }),
    event("second", 2000, { ticketHint: "NX-42" }), event("other", 3000, { source: "claude" })];
  const sync = { branchTicket: () => "NX-42", ticketFile: () => null };
  const result = await tempoFooterAsync(events, PI_DEFAULTS,
    { branchTicket: async () => "NX-42", ticketFile: async () => null },
    "current", "/repo", "2026-09-24");
  assert.equal(result, tempoFooter(events, PI_DEFAULTS, sync, "current", "/repo", "2026-09-24"));
});

test("async footer skips I/O for explicit overrides and command hints", async () => {
  const events = [event("current", 1000, { dir: "/repo", ticketHint: "NX-42" }),
    { ...event("current", 1100), kind: "override", ticket: "NX-99" }];
  const never = async () => { throw new Error("lookup must not run"); };
  assert.equal(await tempoFooterAsync(events, PI_DEFAULTS, { branchTicket: never, ticketFile: never },
    "current", "/repo", "2026-09-24"), "⏱️ NX-99 5m");
});

test("async footer deduplicates directories and skips markers when branch resolves", async () => {
  let calls = 0;
  const events = [event("current", 1000, { dir: "/repo" }), event("second", 2000, { dir: "/repo" })];
  assert.equal(await tempoFooterAsync(events, PI_DEFAULTS, {
    branchTicket: async () => { calls++; return "NX-42"; },
    ticketFile: async () => { throw new Error("marker lookup must not run"); },
  }, "current", "/repo", "2026-09-24"), "⏱️ NX-42 10m");
  assert.equal(calls, 1);
});

test("footer totals match preview accounting across configurations and event histories", async () => {
  const histories = [[], [event("current", 1000)],
    [event("current", 1000, { ticketHint: "NX-42" }), event("second", 1100, { ticketHint: "NX-42" })],
    [event("current", 1000, { dir: "/repo" }), event("other", 1100, { source: "claude" }),
      event("current", 1200), event("bot", 1300, { hl: true })],
    [event("current", 1000), { ...event("current", 1100), kind: "override", ticket: "NX-42" },
      event("second", 1200), { ...event("current", 1300), kind: "override", ticket: null }],
  ];
  const configurations = [PI_DEFAULTS, { ...PI_DEFAULTS, fallback_ticket: "NX-99", min_duration_seconds: 10000 },
    { ...PI_DEFAULTS, bridge_minutes: 2, tail_minutes: 1, round_to_minutes: 15 }];
  const lookups = { branchTicket: () => "NX-42", ticketFile: () => null };
  for (const config of configurations) for (const events of histories) {
    const evidence = sessionEvidence(dropHeadlessAttention(events)).get(sessionKey("pi", "current"));
    const ticket = resolveTicket(evidence ?? { override: null, hint: null, dir: "/repo" }, config, lookups);
    const preview = buildPreview(events, config, lookups, { day: "2026-09-24", dayFinal: false });
    const seconds = ticket ? preview.entries.find((entry) => entry.ticket === ticket)?.rawSeconds ?? 0 : preview.unresolvedSeconds;
    const expected = `⏱️ ${ticket ?? "Unassigned"} ${formatDuration(seconds)}`;
    assert.equal(tempoFooter(events, config, lookups, "current", "/repo", "2026-09-24"), expected);
    assert.equal(await tempoFooterAsync(events, config,
      { branchTicket: async () => "NX-42", ticketFile: async () => null },
      "current", "/repo", "2026-09-24"), expected);
  }
});

test("async footer still skips prohibited tickets at each resolution tier", async () => {
  const events = [event("current", 1000, { dir: "/repo", ticketHint: "ESD-12" })];
  assert.equal(await tempoFooterAsync(events, PI_DEFAULTS, {
    branchTicket: async () => "ESD-13", ticketFile: async () => "NX-42",
  }, "current", "/repo", "2026-09-24"), "⏱️ NX-42 5m");
});
