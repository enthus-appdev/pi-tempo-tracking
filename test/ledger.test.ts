import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  appendEvent,
  isValidSid,
  parseLedger,
  piSessionId,
  readLedger,
  type LedgerEvent,
} from "../src/ledger.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "pi-tempo-"));

test("isValidSid accepts safe ids and rejects paths", () => {
  assert.ok(isValidSid("pi-2f6c1a"));
  assert.ok(isValidSid("abc_DEF-123"));
  assert.ok(!isValidSid(""));
  assert.ok(!isValidSid("/home/dev/.pi/agent/sessions/a.jsonl"));
  assert.ok(!isValidSid("has space"));
  assert.ok(!isValidSid(undefined));
});

test("piSessionId namespaces a pi uuid", () => {
  assert.equal(piSessionId("2f6c1a7e"), "pi-2f6c1a7e");
});

test("piSessionId is idempotent", () => {
  assert.equal(piSessionId("pi-2f6c1a7e"), "pi-2f6c1a7e");
});

test("piSessionId rejects a session file path", () => {
  // pi's hook adapter exposes the session *file* as the id; accounting needs
  // a safe opaque key, so a path must never become a session id.
  assert.equal(piSessionId("/home/dev/.pi/agent/sessions/x/2026_a.jsonl"), null);
  assert.equal(piSessionId(""), null);
  assert.equal(piSessionId(undefined), null);
});

test("parseLedger drops malformed and wrong-shape lines", () => {
  const text = [
    JSON.stringify({ ts: 100, sid: "pi-a", kind: "prompt" }),
    "{not json",
    JSON.stringify({ ts: "nope", sid: "pi-a", kind: "prompt" }),
    JSON.stringify({ ts: 200, sid: "bad sid", kind: "prompt" }),
    JSON.stringify({ ts: 300, sid: "pi-a" }),
    "",
    JSON.stringify({ ts: 400, sid: "pi-b", kind: "tool", dir: "/repo" }),
  ].join("\n");

  const events = parseLedger(text, "pi");
  assert.equal(events.length, 2);
  assert.deepEqual(events.map((e) => e.ts), [100, 400]);
});

test("parseLedger tags legacy events with the fallback source", () => {
  const text = JSON.stringify({ ts: 1, sid: "abc", kind: "prompt" });
  assert.equal(parseLedger(text, "claude")[0].source, "claude");
  assert.equal(parseLedger(text, "pi")[0].source, "pi");
});

test("parseLedger keeps an explicit source over the fallback", () => {
  const text = JSON.stringify({ ts: 1, sid: "pi-a", kind: "prompt", source: "pi" });
  assert.equal(parseLedger(text, "claude")[0].source, "pi");
});

test("parseLedger preserves optional fields including a null override", () => {
  const text = [
    JSON.stringify({ ts: 1, sid: "pi-a", kind: "tool", dir: "/repo", ticketHint: "NX-1" }),
    JSON.stringify({ ts: 2, sid: "pi-a", kind: "override", ticket: null }),
    JSON.stringify({ ts: 3, sid: "pi-a", kind: "prompt", hl: true }),
  ].join("\n");

  const [tool, override, prompt] = parseLedger(text, "pi");
  assert.equal(tool.dir, "/repo");
  assert.equal(tool.ticketHint, "NX-1");
  assert.equal(override.ticket, null);
  assert.equal(prompt.hl, true);
});

test("parseLedger tolerates an unknown future kind", () => {
  const text = JSON.stringify({ ts: 1, sid: "pi-a", kind: "future-kind" });
  assert.equal(parseLedger(text, "pi")[0].kind, "future-kind");
});

test("parseLedger survives a torn final line", () => {
  const text = `${JSON.stringify({ ts: 1, sid: "pi-a", kind: "prompt" })}\n{"ts":2,"sid":"pi-a","ki`;
  assert.equal(parseLedger(text, "pi").length, 1);
});

test("appendEvent creates the directory and round-trips", () => {
  const file = join(tmp(), "ledger", "2026-02-18.jsonl");
  const event: LedgerEvent = { ts: 42, sid: "pi-a", kind: "prompt", source: "pi", dir: "/repo" };

  assert.equal(appendEvent(file, event), true);
  assert.equal(appendEvent(file, { ...event, ts: 43 }), true);

  const lines = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.deepEqual(readLedger(file, "pi").map((e) => e.ts), [42, 43]);
});

test("appendEvent fails open when the path is unusable", () => {
  const dir = tmp();
  const blocker = join(dir, "blocker");
  writeFileSync(blocker, "not a directory");
  // Appending below a regular file cannot succeed; capture must report the
  // failure rather than throwing into a pi event handler.
  assert.equal(appendEvent(join(blocker, "2026-02-18.jsonl"), { ts: 1, sid: "pi-a", kind: "prompt" }), false);
});

test("readLedger treats a missing file as an empty day", () => {
  assert.deepEqual(readLedger(join(tmp(), "nope.jsonl"), "pi"), []);
});
