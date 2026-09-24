import { test } from "node:test";
import assert from "node:assert/strict";

import type { TempoConfig } from "../src/config.ts";
import {
  AUTOMATIC,
  buildSettings,
  describeEffect,
  describeSettings,
  settingEffect,
  type SettingsState,
} from "../src/settings.ts";

const CONFIG: TempoConfig = {
  tempo_api_token: "t",
  jira_account_id: "a",
  min_duration_seconds: 300,
  round_to_minutes: 1,
  bridge_minutes: 15,
  tail_minutes: 5,
  description_prefix: "Pi",
};

const state = (over: Partial<SettingsState> = {}): SettingsState => ({
  disabled: false,
  config: CONFIG,
  branchTicket: null,
  override: null,
  ...over,
});

const row = (rows: ReturnType<typeof buildSettings>, id: string) => rows.find((r) => r.id === id);

test("storage directory is visible and editable before credential setup", () => {
  const storage = row(buildSettings(state({ config: null, storageDirectory: "/data/tempo" })), "storage");
  assert.equal(storage?.label, "Storage directory");
  assert.equal(storage?.currentValue, "/data/tempo");
  assert.ok(storage?.values.includes("Change…"));
});

test("fallback issue is visible and editable with its saved value", () => {
  const fallback = row(buildSettings(state({ config: { ...CONFIG, fallback_ticket: "NX-42" } })), "fallback");
  assert.equal(fallback?.label, "Fallback issue");
  assert.equal(fallback?.currentValue, "NX-42");
  assert.ok(fallback?.values.includes("Change…"));
  assert.equal(row(buildSettings(state({ config: null })), "fallback")?.currentValue, "none");
});

test("tracking and posting are always shown", () => {
  const rows = buildSettings(state());
  assert.equal(row(rows, "tracking")?.currentValue, "on");
  assert.equal(row(rows, "dry-run")?.currentValue, "off");
});

test("current values reflect the live state", () => {
  const rows = buildSettings(state({ disabled: true, config: { ...CONFIG, dry_run: true } }));
  assert.equal(row(rows, "tracking")?.currentValue, "off");
  assert.equal(row(rows, "dry-run")?.currentValue, "on");
});

test("the dry-run row is named after the config key and command", () => {
  // dry_run, /tempo dry-run and the docs all use this term; a different word
  // here would be a fourth name for one concept.
  const dryRun = row(buildSettings(state()), "dry-run");
  assert.equal(dryRun?.label, "Dry run");
  assert.deepEqual(dryRun?.values, ["on", "off"]);
});

test("the header explains what dry run does", () => {
  // This, rather than relabelling, is the answer to two similar on/off rows.
  assert.match(describeSettings(state(), "0m").join("\n"), /Dry run on = .*never sent to Tempo/);
});

test("the ticket row is hidden when there is nothing to switch to", () => {
  assert.equal(row(buildSettings(state()), "ticket"), undefined);
});

test("a branch ticket makes the ticket row switchable", () => {
  const rows = buildSettings(state({ branchTicket: "NX-1234" }));
  assert.deepEqual(row(rows, "ticket")?.values, [AUTOMATIC, "NX-1234"]);
  assert.equal(row(rows, "ticket")?.currentValue, AUTOMATIC);
});

test("an active override is shown and offered even off-branch", () => {
  const rows = buildSettings(state({ override: "NX-9" }));
  assert.equal(row(rows, "ticket")?.currentValue, "NX-9");
  assert.ok(row(rows, "ticket")?.values.includes("NX-9"));
});

test("an override matching the branch is not duplicated", () => {
  const rows = buildSettings(state({ branchTicket: "NX-1234", override: "NX-1234" }));
  assert.deepEqual(row(rows, "ticket")?.values, [AUTOMATIC, "NX-1234"]);
});

test("the fallback and branch are surfaced as context", () => {
  const out = describeSettings(state({ config: { ...CONFIG, fallback_ticket: "NX-42" } }), "1h 5m").join("\n");
  assert.match(out, /Tracked today: 1h 5m/);
  assert.match(out, /Fallback ticket: NX-42/);
  assert.match(out, /Branch ticket: none/);
});

test("no fallback is stated as dropping the time, not left blank", () => {
  const out = describeSettings(state(), "0m").join("\n");
  assert.match(out, /none \(untracked time is dropped\)/);
});

test("an unconfigured install says so", () => {
  const out = describeSettings(state({ config: null }), "0m").join("\n");
  assert.match(out, /run \/tempo setup/);
});

// --- effects ---

test("tracking toggles map to enable and disable", () => {
  assert.deepEqual(settingEffect("tracking", "off", state()), { kind: "disable-tracking" });
  assert.deepEqual(settingEffect("tracking", "on", state()), { kind: "enable-tracking" });
});

test("the dry-run row maps to the dry_run flag", () => {
  assert.deepEqual(settingEffect("dry-run", "on", state()), { kind: "set-dry-run", dryRun: true });
  assert.deepEqual(settingEffect("dry-run", "off", state()), { kind: "set-dry-run", dryRun: false });
});

test("dry run cannot be changed before setup", () => {
  const effect = settingEffect("dry-run", "off", state({ config: null }));
  assert.equal(effect.kind, "rejected");
  assert.match(describeEffect(effect), /\/tempo setup/);
});

test("choosing automatic clears the override", () => {
  assert.deepEqual(settingEffect("ticket", AUTOMATIC, state()), { kind: "set-override", ticket: null });
});

test("choosing a key sets the override", () => {
  assert.deepEqual(settingEffect("ticket", "NX-7", state()), { kind: "set-override", ticket: "NX-7" });
});

test("an unknown row is rejected rather than silently ignored", () => {
  assert.equal(settingEffect("nope", "x", state()).kind, "rejected");
});

test("every effect explains itself", () => {
  const effects = [
    settingEffect("tracking", "off", state()),
    settingEffect("tracking", "on", state()),
    settingEffect("dry-run", "on", state()),
    settingEffect("dry-run", "off", state()),
    settingEffect("ticket", "NX-7", state()),
    settingEffect("ticket", AUTOMATIC, state()),
  ];
  for (const effect of effects) {
    assert.ok(describeEffect(effect).length > 0);
  }
  assert.match(describeEffect(settingEffect("dry-run", "off", state())), /sent to Tempo/);
});
