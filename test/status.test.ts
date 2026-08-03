import { test } from "node:test";
import assert from "node:assert/strict";

import type { EventSource, LedgerEvent } from "../src/ledger.ts";
import { renderStatus } from "../src/status.ts";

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

test("a disabled tracker says so and nothing else", () => {
  const lines = renderStatus([ev("prompt", 0, "pi", "a")], { day: "2026-02-18", disabled: true });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /DISABLED/);
});

test("an empty day reports no attention", () => {
  const lines = renderStatus([], { day: "2026-02-18" });
  assert.match(lines.join("\n"), /no tracked attention yet/);
});

test("sessions are listed with their directory", () => {
  const events = [
    ev("prompt", 0, "pi", "pi-abcdef1234", { dir: "/repo" }),
    ev("prompt", 10, "pi", "pi-abcdef1234", { dir: "/repo" }),
  ];
  const out = renderStatus(events, { day: "2026-02-18" }).join("\n");
  assert.match(out, /abcdef12/);
  assert.match(out, /15m/);
  assert.match(out, /\/repo/);
});

test("an override is shown instead of the directory", () => {
  const events = [
    ev("prompt", 0, "pi", "pi-a", { dir: "/repo" }),
    ev("override", 1, "pi", "pi-a", { ticket: "NX-1234" }),
  ];
  assert.match(renderStatus(events, { day: "2026-02-18" }).join("\n"), /override NX-1234/);
});

test("headless sessions are excluded from status", () => {
  const events = [ev("prompt", 0, "pi", "pi-bot", { hl: true, dir: "/repo" })];
  assert.match(renderStatus(events, { day: "2026-02-18" }).join("\n"), /no tracked attention yet/);
});

test("time owned by another agent is reported separately", () => {
  const events = [
    ev("prompt", 0, "claude", "c1", { dir: "/repo" }),
    ev("prompt", 5, "pi", "pi-p1", { dir: "/repo" }),
  ];
  const out = renderStatus(events, { day: "2026-02-18", source: "pi" }).join("\n");
  // pi owns 5m (its tail); Claude owns the 0->5 window.
  assert.match(out, /attributed to other agents/);
  assert.match(out, /10m total/);
});

test("only the requested source's sessions are detailed", () => {
  const events = [
    ev("prompt", 0, "claude", "c1", { dir: "/claude-repo" }),
    ev("prompt", 5, "pi", "pi-p1", { dir: "/pi-repo" }),
  ];
  const out = renderStatus(events, { day: "2026-02-18", source: "pi" }).join("\n");
  assert.match(out, /pi-repo/);
  assert.ok(!out.includes("/claude-repo"));
});

test("no cross-agent note when the day is single-source", () => {
  const events = [ev("prompt", 0, "pi", "pi-a", { dir: "/repo" })];
  const out = renderStatus(events, { day: "2026-02-18" }).join("\n");
  assert.ok(!out.includes("attributed to other agents"));
});
