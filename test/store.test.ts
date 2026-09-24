import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildConfig, readConfig, readSettings, writeConfig, writeSettings } from "../src/config.ts";
import { defaultTrackingRoot, trackingRoot, setStorageDirectory, configFile } from "../src/paths.ts";

function fixture() {
  const env = { PI_CODING_AGENT_DIR: mkdtempSync(join(tmpdir(), "tempo-settings-")) };
  const root = defaultTrackingRoot(env);
  mkdirSync(root, { recursive: true });
  const config = buildConfig({ token: "private-token", accountId: "private-account", fallbackTicket: "NX-42", dryRun: true })!;
  return { env, root, config };
}
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));

test("config is syncable without auth; changing storage preserves all settings and credentials", () => {
  const { env, root, config } = fixture();
  const file = configFile(root);
  writeConfig(file, config);
  assert.equal(json(file).tempo_api_token, undefined);
  assert.equal(json(file).jira_account_id, undefined);
  assert.deepEqual(json(join(root, "auth.json")), { tempo_api_token: "private-token", jira_account_id: "private-account" });
  assert.equal(statSync(join(root, "auth.json")).mode & 0o777, 0o600);
  setStorageDirectory("/data/tempo", env);
  assert.equal(readConfig(file)?.fallback_ticket, "NX-42");
  assert.equal(readConfig(file)?.dry_run, true);
  assert.equal(readConfig(file)?.tempo_api_token, "private-token");
  setStorageDirectory("", env);
  assert.equal(trackingRoot(env), root);
  assert.equal(readConfig(file)?.tempo_api_token, "private-token");
  assert.equal(existsSync(join(root, "storage.json")), false);
  const other = fixture();
  writeFileSync(configFile(other.root), readFileSync(file));
  assert.equal(readConfig(configFile(other.root)), null);
  assert.equal(readSettings(configFile(other.root)).fallback_ticket, "NX-42");
});

test("settings-only edits never rewrite auth", () => {
  const { root, config } = fixture();
  const file = configFile(root);
  writeConfig(file, config);
  const before = statSync(join(root, "auth.json")).mtimeMs;
  const settings = readSettings(file);
  delete settings.fallback_ticket;
  writeSettings(file, settings);
  assert.equal(readConfig(file)?.fallback_ticket, undefined);
  assert.equal(readConfig(file)?.tempo_api_token, "private-token");
  assert.equal(statSync(join(root, "auth.json")).mtimeMs, before);
});

test("legacy default config migrates credentials to auth once", () => {
  const { env, root, config } = fixture();
  writeFileSync(configFile(root), JSON.stringify(config));
  assert.equal(trackingRoot(env), root);
  assert.equal(json(configFile(root)).tempo_api_token, undefined);
  assert.equal(readConfig(configFile(root))?.tempo_api_token, "private-token");
  const before = statSync(configFile(root)).mtimeMs;
  trackingRoot(env);
  assert.equal(statSync(configFile(root)).mtimeMs, before);
});

test("legacy selection migrates the active config and disabled state without mutating shared storage", () => {
  const { env, root, config } = fixture();
  const custom = mkdtempSync(join(tmpdir(), "tempo-legacy-"));
  writeFileSync(configFile(root), JSON.stringify({ ...config, tempo_api_token: "inactive" }));
  writeFileSync(configFile(custom), JSON.stringify(config));
  writeFileSync(join(custom, ".disabled"), "");
  writeFileSync(join(root, "storage.json"), JSON.stringify({ storage_directory: custom }));
  assert.equal(trackingRoot(env), custom);
  assert.equal(readConfig(configFile(root))?.tempo_api_token, "private-token");
  assert.equal(readConfig(configFile(root))?.fallback_ticket, "NX-42");
  assert.equal(existsSync(join(root, ".disabled")), true);
  assert.equal(existsSync(join(root, "storage.json")), false);
  assert.deepEqual(json(configFile(custom)), config);
  setStorageDirectory("", env);
  assert.equal(readConfig(configFile(root))?.tempo_api_token, "private-token");
});

test("legacy empty selected storage never revives inactive credentials", () => {
  const { env, root, config } = fixture();
  const custom = mkdtempSync(join(tmpdir(), "tempo-empty-"));
  writeFileSync(configFile(root), JSON.stringify(config));
  writeFileSync(join(root, "storage.json"), JSON.stringify({ storage_directory: custom }));
  assert.equal(trackingRoot(env), custom);
  assert.equal(readConfig(configFile(root)), null);
  assert.equal(json(configFile(root)).tempo_api_token, undefined);
});

test("malformed legacy selection or selected config is preserved rather than overwritten", () => {
  const { env, root, config } = fixture();
  writeFileSync(configFile(root), JSON.stringify(config));
  const locator = join(root, "storage.json");
  for (const value of ["broken json", JSON.stringify({ storage_directory: 123 }), JSON.stringify({ storage_directory: "relative" })]) {
    writeFileSync(locator, value);
    assert.throws(() => trackingRoot(env));
    assert.equal(readFileSync(locator, "utf8"), value);
    assert.deepEqual(json(configFile(root)), config);
  }
  const custom = mkdtempSync(join(tmpdir(), "tempo-malformed-"));
  writeFileSync(locator, JSON.stringify({ storage_directory: custom }));
  writeFileSync(configFile(custom), "malformed");
  assert.throws(() => trackingRoot(env));
  assert.equal(existsSync(locator), true);
  assert.deepEqual(json(configFile(root)), config);
});

test("invalid credentials and auth files block migration without deleting legacy values", () => {
  const { env, root, config } = fixture();
  const partial = { ...config, jira_account_id: null };
  writeFileSync(configFile(root), JSON.stringify(partial));
  assert.throws(() => trackingRoot(env), /Invalid stored credentials/);
  assert.deepEqual(json(configFile(root)), partial);
  writeFileSync(configFile(root), JSON.stringify(config));
  writeFileSync(join(root, "auth.json"), "{}");
  assert.throws(() => trackingRoot(env), /Invalid auth.json/);
  assert.deepEqual(json(configFile(root)), config);
});

test("existing auth survives interrupted migration and completed config supersedes a stale selector", () => {
  const { env, root, config } = fixture();
  writeConfig(configFile(root), { ...config, storage_directory: "/data/current" });
  writeFileSync(join(root, "storage.json"), JSON.stringify({ storage_directory: "/data/old" }));
  assert.equal(trackingRoot(env), "/data/current");
  assert.equal(readConfig(configFile(root))?.tempo_api_token, "private-token");
  assert.equal(existsSync(join(root, "storage.json")), false);
  writeFileSync(configFile(root), JSON.stringify({ ...config, tempo_api_token: "stale" }));
  trackingRoot(env);
  assert.equal(readConfig(configFile(root))?.tempo_api_token, "private-token");
});
