/**
 * Wiring smoke tests.
 *
 * The extension is driven through a fake ExtensionAPI so the adapter layer
 * (which pi events map to which classifier, and what reaches disk) is covered
 * without needing a real pi session.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import extension from "../src/index.ts";
import { readLedger, type LedgerEvent } from "../src/ledger.ts";
import { disabledMarker, ledgerFile, localDay, trackingRoot } from "../src/paths.ts";

type Handler = (event: any, ctx: any) => unknown;

interface Harness {
  fire: (name: string, event?: any, ctx?: any) => Promise<void>;
  run: (args: string, ctx?: any) => Promise<void>;
  events: () => LedgerEvent[];
  notices: string[];
  root: string;
}

function harness(mode = "tui", sessionId: string | undefined = "abc123def"): Harness {
  const root = mkdtempSync(join(tmpdir(), "pi-tempo-ext-"));
  process.env.PI_CODING_AGENT_DIR = root;

  const handlers = new Map<string, Handler>();
  const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
  const notices: string[] = [];

  const fakePi = {
    on: (name: string, fn: Handler) => handlers.set(name, fn),
    registerCommand: (name: string, def: any) => commands.set(name, def),
  };
  extension(fakePi as any);

  const baseCtx = {
    cwd: "/repo",
    mode,
    hasUI: true,
    ui: { notify: (m: string) => notices.push(m) },
    sessionManager: { getSessionId: () => sessionId },
  };

  return {
    root,
    notices,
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
    events: () => readLedger(ledgerFile(trackingRoot(), localDay(new Date())), "pi"),
  };
}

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
  const h = harness("print");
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
  const h = harness("tui", "/home/dev/.pi/agent/sessions/x.jsonl");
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
  assert.match(h.notices.join("\n"), /status \| ticket/);
});
