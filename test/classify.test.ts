import { test } from "node:test";
import assert from "node:assert/strict";

import {
  classifyOverride,
  classifyPrompt,
  classifySessionStart,
  classifyToolResult,
  classifyUserBash,
  dirFromCommand,
  dirFromFilePath,
  isAutomationDir,
  ticketHintFromCommand,
} from "../src/classify.ts";

const NOW = 1_700_000_000;
const SID = "pi-2f6c1a7e";

test("an interactive prompt is unflagged attention", () => {
  const e = classifyPrompt({ sid: SID, cwd: "/repo", now: NOW, interactive: true });
  assert.deepEqual(e, { ts: NOW, sid: SID, source: "pi", kind: "prompt", dir: "/repo" });
  assert.equal(e?.hl, undefined);
});

test("a non-interactive prompt is flagged headless", () => {
  const e = classifyPrompt({ sid: SID, cwd: "/repo", now: NOW, interactive: false });
  assert.equal(e?.hl, true);
});

test("classifiers reject an unsafe session id", () => {
  const bad = "/home/dev/.pi/agent/sessions/a.jsonl";
  assert.equal(classifyPrompt({ sid: bad, cwd: "/repo", now: NOW, interactive: true }), null);
  assert.equal(classifySessionStart({ sid: bad, cwd: "/repo", now: NOW }), null);
  assert.equal(classifyToolResult({ sid: bad, toolName: "bash", cwd: "/repo", now: NOW, interactive: true }), null);
  assert.equal(classifyUserBash({ sid: bad, command: "ls", cwd: "/repo", now: NOW }), null);
});

test("session start is evidence, not attention", () => {
  const e = classifySessionStart({ sid: SID, cwd: "/repo", now: NOW });
  assert.equal(e?.kind, "session-start");
  assert.equal(e?.dir, "/repo");
  assert.equal(e?.hl, undefined);
});

test("a failed tool result is ignored", () => {
  const e = classifyToolResult({
    sid: SID, toolName: "bash", input: { command: "false" },
    cwd: "/repo", now: NOW, isError: true, interactive: true,
  });
  assert.equal(e, null);
});

test("answering a question is attention", () => {
  const e = classifyToolResult({
    sid: SID, toolName: "ask_user_question", cwd: "/repo", now: NOW, interactive: true,
  });
  assert.equal(e?.kind, "answer");
  assert.equal(e?.hl, undefined);
});

test("the Claude-style tool name also yields an answer", () => {
  const e = classifyToolResult({
    sid: SID, toolName: "AskUserQuestion", cwd: "/repo", now: NOW, interactive: true,
  });
  assert.equal(e?.kind, "answer");
});

test("a headless answer is flagged", () => {
  const e = classifyToolResult({
    sid: SID, toolName: "ask_user_question", cwd: "/repo", now: NOW, interactive: false,
  });
  assert.equal(e?.hl, true);
});

test("an ordinary tool call is evidence only", () => {
  const e = classifyToolResult({
    sid: SID, toolName: "read", input: { path: "/repo/src/app.ts" },
    cwd: "/elsewhere", now: NOW, interactive: true,
  });
  assert.equal(e?.kind, "tool");
  assert.equal(e?.dir, "/repo/src");
});

test("a write tool accepts Claude's file_path spelling", () => {
  const e = classifyToolResult({
    sid: SID, toolName: "write", input: { file_path: "/repo/docs/x.md" },
    cwd: "/elsewhere", now: NOW, interactive: true,
  });
  assert.equal(e?.dir, "/repo/docs");
});

test("a tool without a path falls back to cwd", () => {
  const e = classifyToolResult({
    sid: SID, toolName: "grep", input: { pattern: "x" }, cwd: "/repo", now: NOW, interactive: true,
  });
  assert.equal(e?.dir, "/repo");
});

test("bash cd retargets the directory", () => {
  const e = classifyToolResult({
    sid: SID, toolName: "bash", input: { command: "cd /other/repo && git status" },
    cwd: "/repo", now: NOW, interactive: true,
  });
  assert.equal(e?.dir, "/other/repo");
});

test("a ticket-acting command becomes a hint", () => {
  const e = classifyToolResult({
    sid: SID, toolName: "bash", input: { command: "atl issue edit NX-1234 --status Done" },
    cwd: "/repo", now: NOW, interactive: true,
  });
  assert.equal(e?.ticketHint, "NX-1234");
});

test("listing and searching are not ticket evidence", () => {
  assert.equal(ticketHintFromCommand("atl issue list --assignee @me"), undefined);
  assert.equal(ticketHintFromCommand("atl issue search NX-1234"), undefined);
  assert.equal(ticketHintFromCommand("echo NX-1234"), undefined);
  assert.equal(ticketHintFromCommand("gh pr list NX-1234"), undefined);
});

test("gh actions that act on a ticket are evidence", () => {
  assert.equal(ticketHintFromCommand("gh pr create --title 'NX-77 fix'"), "NX-77");
  assert.equal(ticketHintFromCommand("gh pr merge NX-88"), "NX-88");
  assert.equal(ticketHintFromCommand("gh issue comment NX-99 -b hi"), "NX-99");
});

test("a typed ! command is attention and can carry a hint", () => {
  const e = classifyUserBash({
    sid: SID, command: "cd /other && atl issue view NX-42", cwd: "/repo", now: NOW,
  });
  assert.equal(e?.kind, "prompt");
  assert.equal(e?.dir, "/other");
  assert.equal(e?.ticketHint, "NX-42");
  assert.equal(e?.hl, undefined);
});

test("no classifier stores prompt, command or output text", () => {
  const allowed = new Set(["ts", "sid", "source", "kind", "dir", "ticketHint", "ticket", "hl"]);
  const events = [
    classifyPrompt({ sid: SID, cwd: "/repo", now: NOW, interactive: true }),
    classifySessionStart({ sid: SID, cwd: "/repo", now: NOW }),
    classifyToolResult({
      sid: SID, toolName: "bash", input: { command: "echo secret-token" },
      cwd: "/repo", now: NOW, interactive: true,
    }),
    classifyUserBash({ sid: SID, command: "echo secret-token", cwd: "/repo", now: NOW }),
  ];

  for (const e of events) {
    assert.ok(e);
    for (const key of Object.keys(e)) assert.ok(allowed.has(key), `unexpected field ${key}`);
    assert.ok(!JSON.stringify(e).includes("secret-token"));
  }
});

test("override events validate the ticket key", () => {
  assert.equal(classifyOverride({ sid: SID, ticket: "NX-1234", now: NOW })?.ticket, "NX-1234");
  assert.equal(classifyOverride({ sid: SID, ticket: null, now: NOW })?.ticket, null);
  assert.equal(classifyOverride({ sid: SID, ticket: "nx-1234", now: NOW }), null);
  assert.equal(classifyOverride({ sid: SID, ticket: "not a ticket", now: NOW }), null);
});

test("automation directories are recognised", () => {
  assert.ok(isAutomationDir("/tmp/council-run"));
  assert.ok(isAutomationDir("/var/folders/xy/T/sandbox"));
  assert.ok(!isAutomationDir("/home/dev/repo"));
  assert.ok(!isAutomationDir(undefined));
});

test("path and command helpers handle edge cases", () => {
  assert.equal(dirFromFilePath("/app.ts"), "/");
  assert.equal(dirFromCommand(undefined, "/repo"), "/repo");
  assert.equal(dirFromCommand("git status", "/repo"), "/repo");
});
