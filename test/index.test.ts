/**
 * Wiring smoke tests.
 *
 * The extension is driven through a fake ExtensionAPI so the adapter layer
 * (which pi events map to which classifier, and what reaches disk) is covered
 * without needing a real pi session.
 */

import { test, afterEach } from "node:test";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import extension, { todaysEvents } from "../src/index.ts";
import { buildConfig, readConfig, readSettings, setDryRun, writeConfig } from "../src/config.ts";
import { readLedger, type LedgerEvent } from "../src/ledger.ts";
import { defaultTrackingRoot, settingsFile, claudeTrackingRoot, configFile, disabledMarker, setStorageDirectory, ledgerFile, localDay, trackingRoot } from "../src/paths.ts";

type Handler = (event: any, ctx: any) => unknown;

interface HarnessOptions {
  mode?: string;
  sessionId?: string;
  /** Answer for every ctx.ui.confirm dialog. */
  confirm?: boolean;
  /** Queued answers for successive ctx.ui.input dialogs. */
  inputs?: (string | undefined)[];
  /** Answer for ctx.ui.select; receives the offered options. */
  select?: (title: string, options: string[]) => string | undefined;
  hasUI?: boolean;
}

interface Harness {
  fire: (name: string, event?: any, ctx?: any) => Promise<void>;
  run: (args: string, ctx?: any) => Promise<void>;
  complete: (prefix: string) => Promise<{ value: string; label: string; description?: string }[] | null>;
  events: () => LedgerEvent[];
  writeClaudeConfig: (config: Record<string, unknown>) => void;
  config: () => ReturnType<typeof readConfig>;
  notices: string[];
  statuses: (string | undefined)[];
  root: string;
}

function harness(options: HarnessOptions = {}): Harness {
  const {
    mode = "tui",
    sessionId = "abc123def",
    confirm = false,
    inputs = [],
    hasUI = true,
    select = () => undefined,
  } = options;

  const root = mkdtempSync(join(tmpdir(), "pi-tempo-ext-"));
  process.env.PI_CODING_AGENT_DIR = root;
  // Isolate Claude's tree: without this, setup would read the developer's real
  // ~/.claude config and its live Tempo token.
  const claudeDir = mkdtempSync(join(tmpdir(), "pi-tempo-claude-"));
  process.env.CLAUDE_CONFIG_DIR = claudeDir;
  delete process.env.TEMPO_API_TOKEN;
  delete process.env.JIRA_ACCOUNT_ID;

  const handlers = new Map<string, Handler>();
  const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
  const notices: string[] = [];
  const statuses: (string | undefined)[] = [];
  const queued = [...inputs];

  const fakePi = {
    on: (name: string, fn: Handler) => handlers.set(name, fn),
    registerCommand: (name: string, def: any) => commands.set(name, def),
  };
  extension(fakePi as any);

  const baseCtx = {
    cwd: "/repo",
    mode,
    hasUI,
    ui: {
      notify: (m: string) => notices.push(m),
      setStatus: (_key: string, text: string | undefined) => statuses.push(text),
      confirm: async () => confirm,
      input: async () => queued.shift(),
      select: async (title: string, opts: string[]) => select(title, opts),
    },
    sessionManager: { getSessionId: () => sessionId },
  };

  cleanups.push(() => handlers.get("session_shutdown")?.({}, baseCtx));
  return {
    root,
    notices,
    statuses,
    writeClaudeConfig: (config) => {
      mkdirSync(join(claudeDir, "tempo-tracking"), { recursive: true });
      writeFileSync(join(claudeDir, "tempo-tracking", "config.json"), JSON.stringify(config));
    },
    config: () => readConfig(settingsFile()),
    fire: async (name, event = {}, ctx = {}) => {
      const fn = handlers.get(name);
      assert.ok(fn, `no handler registered for ${name}`);
      await fn(event, { ...baseCtx, ...ctx });
    },
    run: async (args, ctx = {}) => {
      const cmd = commands.get("tempo");
      assert.ok(cmd, "no /tempo command registered");
      await cmd.handler(args, { ...baseCtx, ...ctx });
    },
    complete: async (prefix) => {
      const cmd = commands.get("tempo") as any;
      assert.ok(cmd?.getArgumentCompletions, "/tempo exposes no argument completions");
      return cmd.getArgumentCompletions(prefix);
    },
    events: () => readLedger(ledgerFile(trackingRoot(), localDay(new Date())), "pi"),
  };
}

test("footer follows overrides and clears immediately when disabled or shut down", async (t) => {
  const h = harness();
  await h.fire("session_start");
  assert.deepEqual(h.statuses, [], "startup must not wait for footer calculation");
  await t.waitFor(() => h.statuses.at(-1) === "⏱️ Unassigned 0m");
  await h.run("ticket NX-42");
  assert.equal(h.statuses.at(-1), "⏱️ NX-42 0m");
  await h.run("off");
  assert.equal(h.statuses.at(-1), undefined);
  await h.run("on");
  assert.equal(h.statuses.at(-1), "⏱️ NX-42 0m");
  await h.fire("session_shutdown");
  assert.equal(h.statuses.at(-1), undefined);
});

test("footer is absent outside the terminal", async () => {
  for (const mode of ["rpc", "json", "print"]) {
    const h = harness({ mode });
    await h.fire("session_start");
    await h.run("ticket NX-42");
    assert.deepEqual(h.statuses, []);
  }
});

test("TEMPO_HEADLESS suppresses every attention path but preserves evidence", async () => {
  const previous = process.env.TEMPO_HEADLESS;
  process.env.TEMPO_HEADLESS = "1";
  try {
    const h = harness();
    await h.fire("session_start");
    await h.fire("input", { source: "interactive" });
    await h.fire("before_agent_start");
    await h.fire("tool_result", { toolName: "ask_user_question", input: {} });
    await h.fire("user_bash", { command: "git status" });
    await h.fire("tool_result", { toolName: "bash", input: { command: "atl --context prod jira issue view NX-42" } });
    const events = h.events();
    const attention = events.filter((e) => e.kind === "prompt" || e.kind === "answer");
    assert.equal(attention.length, 3);
    assert.ok(attention.every((e) => e.hl === true));
    assert.equal(events.find((e) => e.kind === "tool")?.ticketHint, "NX-42");
    assert.equal(events.find((e) => e.kind === "session-start")?.hl, undefined);
  } finally {
    if (previous === undefined) delete process.env.TEMPO_HEADLESS;
    else process.env.TEMPO_HEADLESS = previous;
  }
});

test("fallback dialog saves, validates, cancels and clears in fixed configuration", async () => {
  const h = harness({ inputs: [" nx-42 ", undefined, "nonsense", "ESD-123", "NX-15045", ""] });
  const originalRoot = trackingRoot();
  const custom = mkdtempSync(join(tmpdir(), "pi-tempo-fallback-"));
  setStorageDirectory(custom);
  const original = buildConfig({ token: "test-token", accountId: "test-account" })!;
  writeConfig(settingsFile(), original);
  await h.run("fallback");
  assert.deepEqual(h.config(), { ...original, storage_directory: custom, fallback_ticket: "NX-42" });
  for (let i = 0; i < 4; i++) {
    await h.run("fallback");
    assert.equal(h.config()?.fallback_ticket, "NX-42");
  }
  await h.run("fallback");
  assert.deepEqual(h.config(), { ...original, storage_directory: custom });
  assert.equal(existsSync(configFile(originalRoot)), true);
  assert.equal(existsSync(configFile(custom)), false);
});

test("fallback settings work before authentication and require an interactive UI", async () => {
  const h = harness({ inputs: ["NX-42", "NX-99"] });
  await h.run("fallback");
  assert.equal(readSettings(settingsFile()).fallback_ticket, "NX-42");
  await h.run("fallback", { hasUI: false });
  assert.equal(readSettings(settingsFile()).fallback_ticket, "NX-42");
  assert.equal(h.config(), null);
});

test("daily storage uses Pi without automatic upstream fallback", () => {
  harness();
  const day = "2026-09-24";
  const upstream = claudeTrackingRoot();
  mkdirSync(join(upstream, "ledger"), { recursive: true });
  writeFileSync(ledgerFile(upstream, day), JSON.stringify({
    ts: 60, sid: "upstream", kind: "prompt", client: "Codex",
  }));
  assert.deepEqual(todaysEvents(day), []);

  const primary = trackingRoot();
  mkdirSync(join(primary, "ledger"), { recursive: true });
  writeFileSync(ledgerFile(primary, day), JSON.stringify({
    ts: 120, sid: "pi-primary", kind: "prompt",
  }));
  assert.deepEqual(todaysEvents(day).map((e) => e.sid), ["pi-primary"]);
  assert.equal(todaysEvents(day)[0]?.source, "pi");

  for (const content of ["", "malformed JSON"]) {
    writeFileSync(ledgerFile(primary, day), content);
    assert.deepEqual(todaysEvents(day), []);
  }
  assert.deepEqual(todaysEvents("2026-09-23"), []);
});

test("custom storage redirects data while tracking controls remain global", async () => {
  const h = harness();
  const defaultRoot = trackingRoot();
  const custom = mkdtempSync(join(tmpdir(), "pi-tempo-custom-"));
  setStorageDirectory(custom);
  try {
    await h.fire("input", { source: "interactive" });
    await h.fire("before_agent_start");
    const day = localDay(new Date());
    assert.equal(todaysEvents(day).length, 1);
    assert.ok(existsSync(ledgerFile(custom, day)));
    assert.equal(existsSync(ledgerFile(defaultRoot, day)), false);
    await h.run("ticket NX-42");
    assert.equal(todaysEvents(day).at(-1)?.ticket, "NX-42");
    await h.run("off");
    assert.ok(existsSync(disabledMarker(defaultTrackingRoot())));
    assert.equal(existsSync(disabledMarker(custom)), false);
    await h.fire("user_bash", { command: "git status" });
    assert.equal(todaysEvents(day).length, 2);
  } finally {
    setStorageDirectory("");
  }
});

test("storage dialog persists, resets, rejects relative paths and preserves cancellation", async () => {
  const custom = mkdtempSync(join(tmpdir(), "pi-tempo-dialog-"));
  const h = harness({ inputs: [custom, undefined, "relative/path", ""] });
  const original = trackingRoot();
  await h.run("storage");
  assert.equal(trackingRoot(), custom);
  await h.run("storage");
  assert.equal(trackingRoot(), custom);
  await h.run("storage");
  assert.equal(trackingRoot(), custom);
  assert.ok(h.notices.some((n) => n.includes("absolute path")));
  await h.run("storage");
  assert.equal(trackingRoot(), original);
});

test("session start is recorded as evidence", async () => {
  const h = harness();
  await h.fire("session_start", { reason: "startup" });

  const events = h.events();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "session-start");
  assert.equal(events[0].source, "pi");
  assert.equal(events[0].sid, "pi-abc123def");
});

test("an interactive prompt is recorded as human attention", async () => {
  const h = harness();
  await h.fire("input", { source: "interactive", text: "hello" });
  await h.fire("before_agent_start", { prompt: "hello" });

  const [prompt] = h.events();
  assert.equal(prompt.kind, "prompt");
  assert.equal(prompt.hl, undefined);
});

test("an rpc-sourced turn is flagged headless", async () => {
  const h = harness();
  await h.fire("input", { source: "rpc", text: "hello" });
  await h.fire("before_agent_start", {});

  assert.equal(h.events()[0].hl, true);
});

test("a turn in print mode is headless even if input looked interactive", async () => {
  const h = harness({ mode: "print" });
  await h.fire("input", { source: "interactive" });
  await h.fire("before_agent_start", {});

  assert.equal(h.events()[0].hl, true);
});

test("the interactive flag is consumed, not sticky", async () => {
  const h = harness();
  await h.fire("input", { source: "interactive" });
  await h.fire("before_agent_start", {});
  // A second turn with no new user input is not attention.
  await h.fire("before_agent_start", {});

  const events = h.events();
  assert.equal(events[0].hl, undefined);
  assert.equal(events[1].hl, true);
});

test("a successful tool result is recorded as evidence", async () => {
  const h = harness();
  await h.fire("tool_result", {
    toolName: "bash",
    input: { command: "atl issue view NX-77" },
    isError: false,
  });

  const [tool] = h.events();
  assert.equal(tool.kind, "tool");
  assert.equal(tool.ticketHint, "NX-77");
});

test("a failed tool result is not recorded", async () => {
  const h = harness();
  await h.fire("tool_result", { toolName: "bash", input: { command: "false" }, isError: true });
  assert.equal(h.events().length, 0);
});

test("a typed ! command counts as attention", async () => {
  const h = harness();
  await h.fire("user_bash", { command: "git status", cwd: "/repo" });

  const [event] = h.events();
  assert.equal(event.kind, "prompt");
  assert.equal(event.hl, undefined);
});

test("the user_bash handler returns nothing so pi keeps its bash backend", async () => {
  const h = harness();
  const handlers = new Map<string, Handler>();
  const fakePi = { on: (n: string, f: Handler) => handlers.set(n, f), registerCommand: () => {} };
  extension(fakePi as any);

  const result = await handlers.get("user_bash")!(
    { command: "ls", cwd: "/repo" },
    { cwd: "/repo", mode: "tui", sessionManager: { getSessionId: () => "abc" } },
  );
  assert.equal(result, undefined);
});

test("an unusable session id is skipped rather than recorded", async () => {
  const h = harness({ sessionId: "/home/dev/.pi/agent/sessions/x.jsonl" });
  await h.fire("session_start", {});
  await h.fire("input", { source: "interactive" });
  await h.fire("before_agent_start", {});

  assert.equal(h.events().length, 0);
});

test("handlers never throw back into pi", async () => {
  const h = harness();
  // A context missing everything the handlers reach for.
  await assert.doesNotReject(() => h.fire("tool_result", {}, { sessionManager: undefined }));
  await assert.doesNotReject(() => h.fire("before_agent_start", {}, { cwd: undefined }));
});

test("/tempo ticket records an override", async () => {
  const h = harness();
  await h.run("ticket NX-1234");

  const [override] = h.events();
  assert.equal(override.kind, "override");
  assert.equal(override.ticket, "NX-1234");
  assert.match(h.notices.join("\n"), /NX-1234/);
});

test("/tempo ticket rejects a malformed key", async () => {
  const h = harness();
  await h.run("ticket nope");

  assert.equal(h.events().length, 0);
  assert.match(h.notices.join("\n"), /Usage/);
});

test("/tempo clear records an explicit clear", async () => {
  const h = harness();
  await h.run("clear");

  const [override] = h.events();
  assert.equal(override.kind, "override");
  assert.equal(override.ticket, null);
});

test("/tempo off stops capture and /tempo on resumes it", async () => {
  const h = harness();
  await h.run("off");
  assert.ok(existsSync(disabledMarker(trackingRoot())));

  await h.fire("input", { source: "interactive" });
  await h.fire("before_agent_start", {});
  assert.equal(h.events().length, 0, "no events while disabled");

  await h.run("on");
  assert.ok(!existsSync(disabledMarker(trackingRoot())));

  await h.fire("input", { source: "interactive" });
  await h.fire("before_agent_start", {});
  assert.equal(h.events().length, 1);
});

test("/tempo status reports the day", async () => {
  const h = harness();
  await h.fire("input", { source: "interactive" });
  await h.fire("before_agent_start", {});
  await h.run("status");

  assert.match(h.notices.join("\n"), /attention time per session/);
});

test("an unknown verb lists the supported ones", async () => {
  const h = harness();
  await h.run("wat");
  assert.match(h.notices.join("\n"), /status \| preview \| setup \| ticket/);
});

// --- credentials ---

/** Stub the global fetch that verifyTempoToken resolves at call time. */
async function withFetch<T>(status: number | Error, body: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    if (status instanceof Error) throw status;
    return { status } as Response;
  }) as typeof fetch;
  try {
    return await body();
  } finally {
    globalThis.fetch = original;
  }
}

test("setup and reauthentication preserve preferences independently of data storage", async () => {
  const h = harness({ confirm: true, inputs: ["NX-42", "first-token", "first-account", "second-token", "second-account"] });
  const custom = mkdtempSync(join(tmpdir(), "tempo-data-"));
  setStorageDirectory(custom);
  await h.run("fallback");
  setDryRun(settingsFile(), true);
  await withFetch(200, () => h.run("setup"));
  await withFetch(200, () => h.run("setup"));
  assert.equal(h.config()?.tempo_api_token, "second-token");
  assert.equal(h.config()?.fallback_ticket, "NX-42");
  assert.equal(h.config()?.dry_run, true);
  assert.equal(h.config()?.storage_directory, custom);
  assert.equal(existsSync(configFile(custom)), false);
  assert.equal(existsSync(join(custom, "auth.json")), false);
  setStorageDirectory("");
  assert.equal(h.config()?.tempo_api_token, "second-token");
  assert.equal(h.config()?.fallback_ticket, "NX-42");
});

test("preview uses synced preferences without local authentication", async () => {
  const h = harness({ inputs: ["NX-42"] });
  await h.run("fallback");
  await h.fire("input", { source: "interactive" });
  await h.fire("before_agent_start");
  await h.run("preview");
  assert.equal(h.config(), null);
  assert.equal(readSettings(settingsFile()).fallback_ticket, "NX-42");
  assert.match(h.notices.at(-1)!, /Not configured/);
});

test("/tempo setup seeds credentials from Claude Code", async () => {
  const h = harness({ confirm: true });
  h.writeClaudeConfig({
    tempo_api_token: "claude-token-123456",
    jira_account_id: "557058:abc",
    fallback_ticket: "NX-42",
    description_prefix: "Claude Code",
    round_to_minutes: 5,
  });

  await withFetch(200, () => h.run("setup"));

  const config = h.config();
  assert.equal(config?.tempo_api_token, "claude-token-123456");
  assert.equal(config?.jira_account_id, "557058:abc");
  assert.equal(config?.fallback_ticket, "NX-42");
  // pi keeps its own identity and tuning rather than inheriting Claude's.
  assert.equal(config?.description_prefix, "Pi");
  assert.equal(config?.round_to_minutes, 1);
  assert.equal(config?.dry_run, false, "tracking is live by default");
});

test("declining the seed falls back to the environment", async () => {
  process.env.TEMPO_API_TOKEN = "env-token-9876543210";
  process.env.JIRA_ACCOUNT_ID = "557058:env";
  try {
    const h = harness({ confirm: false });
    h.writeClaudeConfig({ tempo_api_token: "claude-token-123456", jira_account_id: "557058:abc" });
    process.env.TEMPO_API_TOKEN = "env-token-9876543210";
    process.env.JIRA_ACCOUNT_ID = "557058:env";

    await withFetch(200, () => h.run("setup"));

    assert.equal(h.config()?.tempo_api_token, "env-token-9876543210");
  } finally {
    delete process.env.TEMPO_API_TOKEN;
    delete process.env.JIRA_ACCOUNT_ID;
  }
});

test("setup prompts when there is nothing to seed from", async () => {
  const h = harness({ inputs: ["typed-token-0001", "557058:typed"] });
  await withFetch(200, () => h.run("setup"));

  assert.equal(h.config()?.tempo_api_token, "typed-token-0001");
  assert.equal(h.config()?.jira_account_id, "557058:typed");
});

test("a rejected token is never written to disk", async () => {
  const h = harness({ inputs: ["bad-token", "557058:typed"] });
  await withFetch(401, () => h.run("setup"));

  assert.equal(h.config(), null);
  assert.match(h.notices.join("\n"), /rejected/i);
});

test("an unverifiable token is saved only if confirmed", async () => {
  // Offline must not be treated as a bad credential.
  const declining = harness({ inputs: ["maybe-good-token", "557058:x"], confirm: false });
  await withFetch(new Error("ENOTFOUND"), () => declining.run("setup"));
  assert.equal(declining.config(), null);

  const accepting = harness({ inputs: ["maybe-good-token", "557058:x"], confirm: true });
  await withFetch(new Error("ENOTFOUND"), () => accepting.run("setup"));
  assert.equal(accepting.config()?.tempo_api_token, "maybe-good-token");
});

test("cancelling either prompt aborts setup", async () => {
  const h = harness({ inputs: [undefined, undefined] });
  await withFetch(200, () => h.run("setup"));

  assert.equal(h.config(), null);
  assert.match(h.notices.join("\n"), /cancelled/i);
});

test("setup refuses to run without a UI", async () => {
  // In print/JSON mode there is no UI to prompt with, and notify is a no-op
  // there too, so the only observable contract is that setup writes nothing
  // and does not throw.
  const h = harness({ hasUI: false });
  await assert.doesNotReject(() => h.run("setup"));

  assert.equal(h.config(), null);
  assert.equal(h.notices.length, 0);
});

test("an existing config is kept unless reconfigure is confirmed", async () => {
  const h = harness({ inputs: ["first-token-000", "557058:one"], confirm: false });
  await withFetch(200, () => h.run("setup"));
  assert.equal(h.config()?.tempo_api_token, "first-token-000");

  // Same root, second run: declining the reconfigure prompt must not clobber.
  process.env.PI_CODING_AGENT_DIR = h.root;
  await withFetch(200, () => h.run("setup"));
  assert.equal(h.config()?.tempo_api_token, "first-token-000");
});

test("the token is never echoed back through notifications", async () => {
  const h = harness({ inputs: ["super-secret-token", "557058:x"] });
  await withFetch(200, () => h.run("setup"));

  assert.ok(!h.notices.join("\n").includes("super-secret-token"));
});

test("status says when tracking is not configured", async () => {
  const h = harness();
  await h.run("status");
  assert.match(h.notices.join("\n"), /Not configured/);
});

test("status warns once dry_run has been turned on", async () => {
  const h = harness({ inputs: ["token-abcdefghij", "557058:x"] });
  await withFetch(200, () => h.run("setup"));
  setDryRun(configFile(trackingRoot()), true);
  h.notices.length = 0;

  await h.run("status");
  assert.match(h.notices.join("\n"), /Dry run is ON/);
});

// --- discoverability ---

test("/tempo exposes its subcommands through completions", async () => {
  // Extension commands cannot declare an argumentHint, so without this the
  // verbs are invisible and have to be guessed.
  const h = harness();
  const items = await h.complete("");

  assert.ok(items && items.length > 0);
  const values = items.map((i) => i.value);
  for (const verb of ["config", "status", "preview", "setup", "ticket", "clear", "reconcile", "on", "off"]) {
    assert.ok(values.includes(verb), `${verb} is not offered`);
  }
});

test("every offered subcommand explains itself", async () => {
  const h = harness();
  for (const item of (await h.complete("")) ?? []) {
    assert.ok(item.description, `${item.value} has no description`);
  }
});

test("completions narrow as you type", async () => {
  const h = harness();
  assert.deepEqual((await h.complete("st"))?.map((i) => i.value).sort(), ["status", "storage"]);
  assert.equal(await h.complete("nonsense"), null);
});

test("the fallback ticket is never offered as a suggestion", async () => {
  // The fallback is where unresolved time lands automatically. Offering it as
  // an override adds nothing and invites booking real work to the catch-all.
  const h = harness({ confirm: true });
  h.writeClaudeConfig({
    tempo_api_token: "claude-token-123456",
    jira_account_id: "557058:abc",
    fallback_ticket: "NX-42",
  });

  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ status: 200 }) as Response) as typeof fetch;
  try {
    await h.run("setup");
  } finally {
    globalThis.fetch = original;
  }

  const values = (await h.complete("ticket "))?.map((i) => i.value) ?? [];
  assert.ok(!values.includes("ticket NX-42"), `fallback leaked into suggestions: ${JSON.stringify(values)}`);
});


// --- shared setup ---

async function configured(options: HarnessOptions = {}): Promise<Harness> {
  const h = harness({ inputs: ["token-abcdefghij", "557058:x"], ...options });
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ status: 200 }) as Response) as typeof fetch;
  try {
    await h.run("setup");
  } finally {
    globalThis.fetch = original;
  }
  h.notices.length = 0;
  return h;
}

// --- preview ---

test("/tempo preview shows what would be posted", async () => {
  const h = await configured();
  await h.fire("input", { source: "interactive" });
  await h.fire("before_agent_start", {});
  await h.run("ticket NX-1234");
  h.notices.length = 0;

  await h.run("preview");
  const out = h.notices.join("\n");
  assert.match(out, /Would post for/);
  assert.match(out, /NX-1234/);
  assert.match(out, /not checked against Jira/);
});

test("/tempo preview works before setup", async () => {
  // Previewing needs no credentials; only posting does.
  const h = harness();
  await h.run("preview");

  const out = h.notices.join("\n");
  assert.match(out, /Would post for/);
  assert.match(out, /Not configured/);
});

test("/tempo preview says when a dry run would suppress it", async () => {
  const h = await configured();
  setDryRun(configFile(trackingRoot()), true);
  h.notices.length = 0;

  await h.run("preview");
  assert.match(h.notices.join("\n"), /none of this would be posted/);
});

test("preview is offered in completions", async () => {
  const h = harness();
  assert.ok(((await h.complete("pre")) ?? []).some((i) => i.value === "preview"));
});

// --- self-revealing menu ---

test("bare /tempo offers every action with its description", async () => {
  let offered: string[] = [];
  const h = harness({ select: (_t, opts) => { offered = opts; return undefined; } });
  await h.run("");

  for (const verb of ["config", "status", "preview", "setup", "ticket", "clear", "reconcile", "on", "off"]) {
    assert.ok(offered.some((o) => o.startsWith(`${verb} `)), `${verb} missing from the menu`);
  }
  assert.ok(offered.every((o) => o.includes(" — ")), "every entry should explain itself");
});

test("choosing from the menu runs that action", async () => {
  const h = harness({ select: (_t, opts) => opts.find((o) => o.startsWith("status ")) });
  await h.run("");
  assert.match(h.notices.join("\n"), /attention time per session/);
});

test("cancelling the menu does nothing", async () => {
  const h = harness({ select: () => undefined });
  await h.run("");
  assert.equal(h.notices.length, 0);
});

test("bare /tempo falls back to status without a UI", async () => {
  const h = harness({ hasUI: false });
  await assert.doesNotReject(() => h.run(""));
});




test("bare /tempo ticket asks for the key", async () => {
  const h = harness({ inputs: ["NX-4321"] });
  await h.run("ticket");

  const [override] = h.events();
  assert.equal(override.kind, "override");
  assert.equal(override.ticket, "NX-4321");
});

test("a malformed typed key is rejected, not recorded", async () => {
  const h = harness({ inputs: ["nonsense"] });
  await h.run("ticket");

  assert.equal(h.events().length, 0);
  assert.match(h.notices.join("\n"), /not a ticket key/);
});

test("cancelling the ticket prompt records nothing", async () => {
  const h = harness({ inputs: [undefined] });
  await h.run("ticket");

  assert.equal(h.events().length, 0);
});
