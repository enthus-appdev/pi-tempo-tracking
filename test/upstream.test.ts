import { test } from "node:test";
import assert from "node:assert/strict";
import { ticketHintFromCommand } from "../src/classify.ts";
import { isPersonalFallback, PI_DEFAULTS } from "../src/config.ts";
import { parseLedger } from "../src/ledger.ts";
import { buildPreview, resolveTicket } from "../src/preview.ts";
import { attentionWindows, dropHeadlessAttention, secondsPerSession } from "../src/timeline.ts";

const config = { ...PI_DEFAULTS, tempo_api_token: "test", jira_account_id: "test" };

test("atl global flags retain action hints but not list/search hints", () => {
  for (const flags of ["--context prod", "--context=prod", "--context   prod", "-c prod", "--verbose --context prod"]) {
    assert.equal(ticketHintFromCommand(`atl ${flags} jira issue view NX-42`), "NX-42");
    for (const verb of ["list", "search"]) {
      assert.equal(ticketHintFromCommand(`atl ${flags} jira issue ${verb} NX-42`), undefined);
    }
  }
});

test("ESD is skipped at every resolution tier, including fallback and final-day folding", () => {
  const evidence = { override: "ESD-1", hint: "ESD-2", dir: "/repo" };
  const deps = { branchTicket: () => "ESD-3", ticketFile: () => "ESD-4" };
  assert.equal(resolveTicket(evidence, { fallback_ticket: "ESD-5" }, deps), null);
  assert.equal(resolveTicket(evidence, { fallback_ticket: "NX-9" }, deps), "NX-9");
  assert.equal(resolveTicket(evidence, {}, { ...deps, branchTicket: () => "NX-3" }), "NX-3");
  assert.equal(isPersonalFallback("ESD-5"), false);
  const preview = buildPreview([
    { ts: 0, sid: "p", source: "pi", kind: "prompt", ticketHint: "NX-1" },
  ], { ...config, min_duration_seconds: 600, fallback_ticket: "ESD-5" }, deps,
  { day: "2026-09-24", dayFinal: true });
  assert.ok(preview.entries.every((entry) => entry.ticket !== "ESD-5" && entry.postSeconds === 0));
});

test("shared upstream ledger distinguishes Codex and legacy Claude sessions", () => {
  const events = parseLedger([
    { ts: 0, sid: "same", kind: "prompt" },
    { ts: 60, sid: "same", kind: "prompt", client: "Codex" },
    { ts: 120, sid: "same", kind: "prompt", source: "pi", client: "Codex" },
    { ts: 150, sid: "robot", kind: "prompt", client: "Codex", hl: true },
  ].map((e) => JSON.stringify(e)).join("\n"), "claude");
  assert.deepEqual(events.map((e) => e.source), ["claude", "codex", "pi", "codex"]);
  const totals = secondsPerSession(attentionWindows(dropHeadlessAttention(events)));
  assert.deepEqual(totals.map((s) => [s.source, s.seconds]), [["claude", 60], ["codex", 60], ["pi", 300]]);
});
