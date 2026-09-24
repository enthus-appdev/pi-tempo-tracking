import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

import {
  claudeTrackingRoot,
  configFile,
  disabledMarker,
  ledgerDir,
  ledgerFile,
  localDay,
  piConfigDir,
  stateDir,
  trackingRoot,
} from "../src/paths.ts";

test("piConfigDir defaults to ~/.pi/agent", () => {
  assert.equal(piConfigDir({}, "/home/dev"), join("/home/dev", ".pi", "agent"));
});

test("piConfigDir honours PI_CODING_AGENT_DIR", () => {
  assert.equal(piConfigDir({ PI_CODING_AGENT_DIR: "/custom/root" }, "/home/dev"), "/custom/root");
});

test("piConfigDir ignores blank overrides", () => {
  assert.equal(piConfigDir({ PI_CODING_AGENT_DIR: "   " }, "/home/dev"), join("/home/dev", ".pi", "agent"));
});

test("tracking paths hang off the resolved config root", () => {
  const root = trackingRoot({ PI_CODING_AGENT_DIR: "/custom" }, "/home/dev");
  assert.equal(root, join("/custom", "tempo-tracking"));
  assert.equal(ledgerDir(root), join(root, "ledger"));
  assert.equal(ledgerFile(root, "2026-02-18"), join(root, "ledger", "2026-02-18.jsonl"));
  assert.equal(stateDir(root), join(root, "state"));
  assert.equal(configFile(root), join(root, "config.json"));
  assert.equal(disabledMarker(root), join(root, ".disabled"));
});

test("custom storage overrides the Pi root and accepts home-relative paths", () => {
  assert.equal(trackingRoot({ TEMPO_STORAGE_DIR: " /data/tempo ", PI_CODING_AGENT_DIR: "/ignored" }), "/data/tempo");
  assert.equal(trackingRoot({ TEMPO_STORAGE_DIR: "~/tracking" }, "/home/dev"), "/home/dev/tracking");
  assert.equal(trackingRoot({ TEMPO_STORAGE_DIR: " " }, "/home/dev"), "/home/dev/.pi/agent/tempo-tracking");
  assert.throws(() => trackingRoot({ TEMPO_STORAGE_DIR: "relative/path" }), /absolute path/);
});

test("tracking root stays separate from Claude Code's", () => {
  const root = trackingRoot({}, "/home/dev");
  assert.ok(!root.includes(".claude"));
  assert.ok(root.startsWith(join("/home/dev", ".pi")));
});

test("claudeTrackingRoot points at Claude Code's own tree", () => {
  const claude = claudeTrackingRoot({}, "/home/dev");
  assert.equal(claude, join("/home/dev", ".claude", "tempo-tracking"));
  // Upstream storage is not selected by default.
  assert.notEqual(claude, trackingRoot({}, "/home/dev"));
});

test("claudeTrackingRoot honours CLAUDE_CONFIG_DIR", () => {
  assert.equal(
    claudeTrackingRoot({ CLAUDE_CONFIG_DIR: "/relocated" }, "/home/dev"),
    join("/relocated", "tempo-tracking"),
  );
});

test("localDay formats a zero-padded local calendar date", () => {
  assert.equal(localDay(new Date(2026, 1, 3, 23, 59, 59)), "2026-02-03");
  assert.equal(localDay(new Date(2026, 11, 31, 0, 0, 0)), "2026-12-31");
});

test("localDay uses local time, not UTC", () => {
  // A local-midnight date must report its own calendar day regardless of the
  // machine's UTC offset; using toISOString() here would drift by a day for
  // any negative offset.
  const d = new Date(2026, 5, 15, 0, 30, 0);
  assert.equal(localDay(d), "2026-06-15");
});
