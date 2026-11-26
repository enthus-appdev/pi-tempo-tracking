import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheLookup, createFooterReader, type FooterSnapshot } from "../src/footer-reader.ts";
import { ledgerFile, localDay } from "../src/paths.ts";

const signal = () => new AbortController().signal;

test("directory caching remembers multiple directories, including null misses", async () => {
  const calls: string[] = [];
  let now = 0;
  const lookup = cacheLookup(async (dir) => { calls.push(dir); return dir === "a" ? "NX-1" : null; }, () => now);
  assert.equal(await lookup("a"), "NX-1");
  assert.equal(await lookup("b"), null);
  assert.equal(await lookup("a"), "NX-1");
  assert.equal(await lookup("b"), null);
  assert.deepEqual(calls, ["a", "b"]);
  now = 10_001;
  await lookup("a");
  assert.deepEqual(calls, ["a", "b", "a"]);
});

test("directory cache bounds retained entries", async () => {
  let calls = 0;
  const lookup = cacheLookup(async () => { calls++; return null; }, Date.now, 10_000, 2);
  await lookup("a"); await lookup("b"); await lookup("c"); await lookup("a");
  assert.equal(calls, 4);
});

test("cache failures are not retained", async () => {
  let calls = 0;
  const lookup = cacheLookup(async () => { if (++calls === 1) throw new Error("cancelled"); return "NX-1"; });
  await assert.rejects(lookup("a"));
  assert.equal(await lookup("a"), "NX-1");
  assert.equal(calls, 2);
});

test("in-flight duplicate lookups share one operation", async () => {
  let resolve!: (value: string) => void;
  let calls = 0;
  const lookup = cacheLookup(async () => { calls++; return new Promise<string>((done) => { resolve = done; }); });
  const one = lookup("a"), two = lookup("a");
  resolve("NX-1");
  assert.deepEqual(await Promise.all([one, two]), ["NX-1", "NX-1"]);
  assert.equal(calls, 1);
});

function fixture(t: { after: (fn: () => void) => void }) {
  const configDir = mkdtempSync(join(tmpdir(), "tempo-footer-reader-"));
  t.after(() => rmSync(configDir, { recursive: true, force: true }));
  const root = join(configDir, "tempo-tracking");
  mkdirSync(join(root, "ledger"), { recursive: true });
  const input: FooterSnapshot = { configDir, sessionId: "pi-test", cwd: configDir, headless: false };
  return { root, configDir, input };
}

test("reader respects selected storage and needs no credentials", async (t) => {
  const { root, configDir, input } = fixture(t);
  const selected = join(configDir, "selected");
  mkdirSync(join(selected, "ledger"), { recursive: true });
  writeFileSync(join(root, "config.json"), JSON.stringify({ storage_directory: selected }));
  writeFileSync(ledgerFile(selected, localDay(new Date())), JSON.stringify({
    sid: "pi-test", kind: "prompt", source: "pi", ts: 1000, ticketHint: "NX-42",
  }) + "\n");
  assert.equal(await createFooterReader().read(input, signal()), "⏱️ NX-42 5m");
});

test("reader uses the requested day and sees external ledger appends", async (t) => {
  const { root, input } = fixture(t);
  writeFileSync(join(root, "config.json"), JSON.stringify({ fallback_ticket: "NX-42" }));
  const reader = createFooterReader();
  assert.equal(await reader.read(input, signal()), "⏱️ NX-42 0m");
  writeFileSync(ledgerFile(root, localDay(new Date())), JSON.stringify({
    sid: "pi-test", kind: "prompt", source: "pi", ts: 1000,
  }) + "\n");
  assert.equal(await reader.read(input, signal()), "⏱️ NX-42 5m");
});

test("disabled, headless and missing-id sessions have no footer", async (t) => {
  const { root, input } = fixture(t);
  writeFileSync(join(root, ".disabled"), "");
  const reader = createFooterReader();
  assert.equal(await reader.read(input, signal()), undefined);
  assert.equal(await reader.read({ ...input, headless: true }, signal()), undefined);
  assert.equal(await reader.read({ ...input, sessionId: null }, signal()), undefined);
});

test("invalid storage preferences fail rather than silently reading another store", async (t) => {
  const { root, input } = fixture(t);
  for (const config of ["[]", '{"storage_directory":4}', '{"storage_directory":"relative"}', "malformed"]) {
    writeFileSync(join(root, "config.json"), config);
    await assert.rejects(createFooterReader().read(input, signal()));
  }
});

test("cancelled readers stop before ticket resolution", async (t) => {
  const { input } = fixture(t);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(createFooterReader().read(input, controller.signal));
});
