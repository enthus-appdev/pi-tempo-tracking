import { test } from "node:test";
import assert from "node:assert/strict";
import { tempoFooter } from "../src/footer.ts";
import { PI_DEFAULTS, type TempoSettings } from "../src/config.ts";
import type { LedgerEvent } from "../src/ledger.ts";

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
