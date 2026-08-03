import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildConfig,
  isPersonalFallback,
  parseConfig,
  PI_DEFAULTS,
  readConfig,
  redactConfig,
  seedFromConfig,
  SHARED_FALLBACK_TICKET,
  verifyTempoToken,
  writeConfig,
  type TempoConfig,
} from "../src/config.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "pi-tempo-cfg-"));
const TOKEN = "tempo-token-value-0123456789";
const ACCOUNT = "557058:abc-def";

test("buildConfig requires both credentials", () => {
  assert.equal(buildConfig({ token: "", accountId: ACCOUNT }), null);
  assert.equal(buildConfig({ token: TOKEN, accountId: "  " }), null);
});

test("buildConfig applies pi's own defaults", () => {
  const config = buildConfig({ token: TOKEN, accountId: ACCOUNT });
  assert.equal(config?.description_prefix, "Pi");
  // 1-minute rounding: pi and Claude post separate worklogs, so 5-minute
  // increments on each would inflate a day spent switching tools.
  assert.equal(config?.round_to_minutes, 1);
  // Live by default: an extension that silently does not do the thing it was
  // installed for is surprising. /tempo plan covers inspection on demand.
  assert.equal(config?.dry_run, false);
});

test("buildConfig keeps a personal fallback and drops anything else", () => {
  assert.equal(buildConfig({ token: TOKEN, accountId: ACCOUNT, fallbackTicket: "NX-42" })?.fallback_ticket, "NX-42");
  assert.equal(buildConfig({ token: TOKEN, accountId: ACCOUNT, fallbackTicket: "nx-42" })?.fallback_ticket, undefined);
  assert.equal(buildConfig({ token: TOKEN, accountId: ACCOUNT })?.fallback_ticket, undefined);
});

test("the retired shared fallback is never accepted", () => {
  assert.ok(!isPersonalFallback(SHARED_FALLBACK_TICKET));
  const config = buildConfig({ token: TOKEN, accountId: ACCOUNT, fallbackTicket: SHARED_FALLBACK_TICKET });
  assert.equal(config?.fallback_ticket, undefined);
});

test("dry run remains available as an explicit opt-in", () => {
  assert.equal(buildConfig({ token: TOKEN, accountId: ACCOUNT, dryRun: true })?.dry_run, true);
  assert.equal(buildConfig({ token: TOKEN, accountId: ACCOUNT, dryRun: false })?.dry_run, false);
});

test("parseConfig rejects input without usable credentials", () => {
  assert.equal(parseConfig("not json"), null);
  assert.equal(parseConfig("[]"), null);
  assert.equal(parseConfig(JSON.stringify({ jira_account_id: ACCOUNT })), null);
  assert.equal(parseConfig(JSON.stringify({ tempo_api_token: TOKEN })), null);
  assert.equal(parseConfig(JSON.stringify({ tempo_api_token: "", jira_account_id: ACCOUNT })), null);
});

test("parseConfig fills missing tuning values with defaults", () => {
  const config = parseConfig(JSON.stringify({ tempo_api_token: TOKEN, jira_account_id: ACCOUNT }));
  assert.equal(config?.bridge_minutes, PI_DEFAULTS.bridge_minutes);
  assert.equal(config?.min_duration_seconds, PI_DEFAULTS.min_duration_seconds);
  assert.equal(config?.description_prefix, "Pi");
});

test("parseConfig rejects nonsense tuning values", () => {
  const config = parseConfig(
    JSON.stringify({
      tempo_api_token: TOKEN,
      jira_account_id: ACCOUNT,
      bridge_minutes: -5,
      round_to_minutes: 0,
      description_prefix: "",
    }),
  );
  assert.equal(config?.bridge_minutes, PI_DEFAULTS.bridge_minutes);
  assert.equal(config?.round_to_minutes, PI_DEFAULTS.round_to_minutes, "zero rounding would divide by zero");
  assert.equal(config?.description_prefix, "Pi");
});

test("parseConfig treats the shared fallback as no fallback", () => {
  const config = parseConfig(
    JSON.stringify({ tempo_api_token: TOKEN, jira_account_id: ACCOUNT, fallback_ticket: SHARED_FALLBACK_TICKET }),
  );
  assert.equal(config?.fallback_ticket, undefined);
});

test("parseConfig defaults dry_run to false once a config exists", () => {
  const config = parseConfig(JSON.stringify({ tempo_api_token: TOKEN, jira_account_id: ACCOUNT }));
  assert.equal(config?.dry_run, false);
});

test("bucket auto-fill stays off unless explicitly listed", () => {
  const off = parseConfig(JSON.stringify({ tempo_api_token: TOKEN, jira_account_id: ACCOUNT }));
  assert.equal(off?.bucket_projects, undefined);

  const on = parseConfig(
    JSON.stringify({ tempo_api_token: TOKEN, jira_account_id: ACCOUNT, bucket_projects: ["NX", 7] }),
  );
  assert.deepEqual(on?.bucket_projects, ["NX"]);
});

test("writeConfig round-trips and is owner-only", () => {
  const file = join(tmp(), "nested", "config.json");
  const config = buildConfig({ token: TOKEN, accountId: ACCOUNT, fallbackTicket: "NX-42" })!;
  writeConfig(file, config);

  assert.deepEqual(readConfig(file), config);
  // The file holds a bearer token; it must not be group- or world-readable.
  assert.equal(statSync(file).mode & 0o077, 0);
});

test("readConfig returns null for a missing or corrupt file", () => {
  const dir = tmp();
  assert.equal(readConfig(join(dir, "absent.json")), null);

  const corrupt = join(dir, "corrupt.json");
  writeFileSync(corrupt, '{"tempo_api_token":');
  assert.equal(readConfig(corrupt), null);
});

test("seeding carries the identity but not pi's own tuning", () => {
  const claude: TempoConfig = {
    tempo_api_token: TOKEN,
    jira_account_id: ACCOUNT,
    min_duration_seconds: 300,
    round_to_minutes: 5,
    bridge_minutes: 15,
    tail_minutes: 5,
    description_prefix: "Claude Code",
    fallback_ticket: "NX-42",
  };
  const seed = seedFromConfig(claude);
  assert.deepEqual(seed, { token: TOKEN, accountId: ACCOUNT, fallbackTicket: "NX-42" });

  // Seeding must not drag Claude's description or rounding into pi.
  const config = buildConfig({ token: seed!.token, accountId: seed!.accountId, fallbackTicket: seed!.fallbackTicket })!;
  assert.equal(config.description_prefix, "Pi");
  assert.equal(config.round_to_minutes, 1);
});

test("seeding refuses an unusable or shared-fallback source", () => {
  assert.equal(seedFromConfig(null), null);
  assert.equal(seedFromConfig({ tempo_api_token: "", jira_account_id: ACCOUNT } as TempoConfig), null);

  const shared = seedFromConfig({
    tempo_api_token: TOKEN,
    jira_account_id: ACCOUNT,
    fallback_ticket: SHARED_FALLBACK_TICKET,
  } as TempoConfig);
  assert.equal(shared?.fallbackTicket, undefined);
});

test("redactConfig never reveals the token", () => {
  const config = buildConfig({ token: TOKEN, accountId: ACCOUNT })!;
  const shown = JSON.stringify(redactConfig(config));
  assert.ok(!shown.includes(TOKEN));
  assert.match(shown, /<set, \d+ chars>/);
});

// --- token verification ---

const respond = (status: number) => (async () => ({ status })) as unknown as typeof fetch;

test("a 200 means the token works", async () => {
  assert.equal(await verifyTempoToken(TOKEN, respond(200)), "valid");
});

test("401 and 403 mean the token was rejected", async () => {
  assert.equal(await verifyTempoToken(TOKEN, respond(401)), "unauthorized");
  assert.equal(await verifyTempoToken(TOKEN, respond(403)), "unauthorized");
});

test("a network failure is not reported as a bad token", async () => {
  // Rotating a valid credential because the laptop was offline would be worse
  // than doing nothing, so transport errors stay distinct from rejection.
  const failing = (async () => {
    throw new Error("ENOTFOUND");
  }) as unknown as typeof fetch;
  assert.equal(await verifyTempoToken(TOKEN, failing), "unreachable");
  assert.equal(await verifyTempoToken(TOKEN, respond(500)), "unreachable");
});

test("the token is sent as a bearer credential", async () => {
  let seen: Record<string, string> | undefined;
  const capturing = (async (_url: string, init: any) => {
    seen = init.headers;
    return { status: 200 };
  }) as unknown as typeof fetch;

  await verifyTempoToken(TOKEN, capturing);
  assert.equal(seen?.Authorization, `Bearer ${TOKEN}`);
});
