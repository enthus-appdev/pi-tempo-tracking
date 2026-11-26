import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TempoConfig } from "../src/config.ts";
import type { EventSource, LedgerEvent } from "../src/ledger.ts";
import { buildPreview, renderPreview, resolveTicket } from "../src/preview.ts";
import { tempoTicketFile } from "../src/ticketfile.ts";

const T0 = 1_700_000_000;
const min = (n: number) => n * 60;

const CONFIG: TempoConfig = {
  tempo_api_token: "t",
  jira_account_id: "a",
  min_duration_seconds: 300,
  round_to_minutes: 1,
  bridge_minutes: 15,
  tail_minutes: 5,
  description_prefix: "Pi",
};

const NO_IO = { branchTicket: () => null, ticketFile: () => null };

function ev(
  kind: string,
  atMinutes: number,
  source: EventSource,
  sid: string,
  extra: Partial<LedgerEvent> = {},
): LedgerEvent {
  return { ts: T0 + min(atMinutes), sid, kind, source, ...extra };
}

const plan = (events: LedgerEvent[], config: Partial<TempoConfig> = {}, dayFinal = false, deps = NO_IO) =>
  buildPreview(events, { ...CONFIG, ...config }, deps, { day: "2026-02-18", dayFinal });

// --- ticket resolution ---

test("an override beats every other signal", () => {
  const evidence = { override: "NX-1", dir: "/repo", hint: "NX-2" };
  const never = () => { throw new Error("override must bypass filesystem lookups"); };
  const deps = { branchTicket: never, ticketFile: never };
  assert.equal(resolveTicket(evidence, CONFIG, deps), "NX-1");
});

test("a command hint beats the branch and a marker file", () => {
  const evidence = { override: null, dir: "/repo", hint: "NX-2" };
  const never = () => { throw new Error("hint must bypass filesystem lookups"); };
  const deps = { branchTicket: never, ticketFile: never };
  assert.equal(resolveTicket(evidence, CONFIG, deps), "NX-2");
});

test("a command hint is used when the branch has no key", () => {
  const evidence = { override: null, dir: "/repo", hint: "NX-2" };
  assert.equal(resolveTicket(evidence, CONFIG, { ...NO_IO, ticketFile: () => "NX-4" }), "NX-2");
});

test("a marker file is the last automatic signal", () => {
  const evidence = { override: null, dir: "/repo", hint: null };
  assert.equal(resolveTicket(evidence, CONFIG, { ...NO_IO, ticketFile: () => "NX-4" }), "NX-4");
});

test("the fallback applies only when nothing else resolves", () => {
  const evidence = { override: null, dir: "/repo", hint: null };
  assert.equal(resolveTicket(evidence, { fallback_ticket: "NX-9" }, NO_IO), "NX-9");
  assert.equal(resolveTicket(evidence, {}, NO_IO), null);
});

test("the retired shared fallback is never used", () => {
  const evidence = { override: null, dir: null, hint: null };
  assert.equal(resolveTicket(evidence, { fallback_ticket: "NX-15045" }, NO_IO), null);
});

// --- plan totals ---

test("a resolved session becomes a postable entry", () => {
  const events = [
    ev("prompt", 0, "pi", "p1", { dir: "/repo" }),
    ev("prompt", 20, "pi", "p1", { dir: "/repo" }),
    ev("override", 21, "pi", "p1", { ticket: "NX-1" }),
  ];
  // The 20m gap exceeds the 15m bridge, so each prompt only earns its 5m
  // tail rather than the whole span.
  const result = plan(events);
  assert.deepEqual(result.entries, [
    { ticket: "NX-1", rawSeconds: min(10), postSeconds: min(10), state: "postable" },
  ]);
});

test("rounding is applied once, upwards", () => {
  const events = [
    ev("prompt", 0, "pi", "p1"),
    ev("prompt", 11, "pi", "p1"),
    ev("override", 12, "pi", "p1", { ticket: "NX-1" }),
  ];
  // 16m of attention at 5-minute rounding becomes 20m.
  const result = plan(events, { round_to_minutes: 5 });
  assert.equal(result.entries[0].postSeconds, min(20));
  assert.equal(result.entries[0].rawSeconds, min(16));
});

test("sub-minimum time is withheld while the day is open", () => {
  const events = [
    ev("prompt", 0, "pi", "p1"),
    ev("override", 1, "pi", "p1", { ticket: "NX-1" }),
  ];
  // A single interaction earns one 5m tail, below a 10m minimum.
  const result = plan(events, { min_duration_seconds: 600 });
  assert.equal(result.entries[0].state, "below-minimum");
  assert.equal(result.entries[0].postSeconds, 0);
});

test("a finished day folds slivers into the fallback", () => {
  const events = [
    ev("prompt", 0, "pi", "p1"),
    ev("override", 1, "pi", "p1", { ticket: "NX-1" }),
  ];
  const result = plan(events, { min_duration_seconds: 600, fallback_ticket: "NX-9" }, true);
  const fallback = result.entries.find((e) => e.ticket === "NX-9");
  assert.ok(fallback, "sliver should be conserved on the fallback");
  assert.equal(fallback.state, "postable");
  assert.equal(fallback.rawSeconds, min(5));
});

test("slivers are dropped on a finished day with no fallback", () => {
  const events = [
    ev("prompt", 0, "pi", "p1"),
    ev("override", 1, "pi", "p1", { ticket: "NX-1" }),
  ];
  const result = plan(events, { min_duration_seconds: 600 }, true);
  assert.equal(result.entries[0].state, "below-minimum");
});

test("unresolved time is reported, never guessed onto a ticket", () => {
  const events = [ev("prompt", 0, "pi", "p1", { dir: "/repo" }), ev("prompt", 20, "pi", "p1", { dir: "/repo" })];
  const result = plan(events);
  assert.deepEqual(result.entries, []);
  assert.equal(result.unresolvedSeconds, min(10));
});

test("another agent's time is separated, not counted", () => {
  const events = [
    ev("prompt", 0, "claude", "c1"),
    ev("prompt", 10, "pi", "p1"),
    ev("override", 11, "pi", "p1", { ticket: "NX-1" }),
  ];
  const result = plan(events);
  // Claude owns 0->10; pi owns its own window only.
  assert.equal(result.otherAgentSeconds, min(10));
  assert.equal(result.entries[0].rawSeconds, min(5));
});

test("headless sessions contribute nothing", () => {
  const events = [
    ev("prompt", 0, "pi", "bot", { hl: true }),
    ev("override", 1, "pi", "bot", { ticket: "NX-1" }),
  ];
  const result = plan(events);
  assert.deepEqual(result.entries, []);
  assert.equal(result.unresolvedSeconds, 0);
});

test("sessions sharing a ticket are merged", () => {
  const events = [
    ev("prompt", 0, "pi", "p1"),
    ev("override", 1, "pi", "p1", { ticket: "NX-1" }),
    ev("prompt", 20, "pi", "p2"),
    ev("override", 21, "pi", "p2", { ticket: "NX-1" }),
  ];
  const result = plan(events);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].ticket, "NX-1");
});

// --- rendering ---

test("the preview lists tickets, totals and caveats", () => {
  const events = [
    ev("prompt", 0, "pi", "p1"),
    ev("prompt", 20, "pi", "p1"),
    ev("override", 21, "pi", "p1", { ticket: "NX-1" }),
  ];
  const out = renderPreview(plan(events), CONFIG).join("\n");
  assert.match(out, /NX-1/);
  assert.match(out, /total/);
  assert.match(out, /not checked against Jira/);
});

test("an empty plan says so rather than showing a blank table", () => {
  const out = renderPreview(plan([]), CONFIG).join("\n");
  assert.match(out, /nothing would be posted/);
});

test("withheld and unresolved time are explained", () => {
  const events = [
    ev("prompt", 0, "pi", "p1"),
    ev("override", 1, "pi", "p1", { ticket: "NX-1" }),
  ];
  const config = { ...CONFIG, min_duration_seconds: 600 };
  const out = renderPreview(plan(events, { min_duration_seconds: 600 }), config).join("\n");
  assert.match(out, /withheld, under the 10m minimum/);
});

// --- marker files ---

test("tempoTicketFile finds the nearest marker walking up", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-tempo-marker-"));
  const nested = join(root, "a", "b");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(root, ".tempo-ticket"), "NX-77\n");

  assert.equal(tempoTicketFile(nested), "NX-77");
});

test("tempoTicketFile ignores a malformed marker", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-tempo-marker-"));
  writeFileSync(join(root, ".tempo-ticket"), "not-a-ticket");
  assert.equal(tempoTicketFile(root), null);
});

test("tempoTicketFile returns null when there is no marker", () => {
  assert.equal(tempoTicketFile(mkdtempSync(join(tmpdir(), "pi-tempo-nomarker-"))), null);
});
