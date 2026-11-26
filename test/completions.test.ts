import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { completeArguments, VERBS } from "../src/completions.ts";
import { branchTicket, branchTicketAsync } from "../src/git.ts";

const values = (items: ReturnType<typeof completeArguments>) => (items ?? []).map((i) => i.value);

test("an empty prefix offers every verb", () => {
  const offered = values(completeArguments(""));
  for (const verb of VERBS) {
    assert.ok(offered.includes(verb.value), `${verb.value} is not offered`);
  }
});

test("every verb carries a description", () => {
  for (const item of completeArguments("") ?? []) {
    assert.ok(item.description && item.description.length > 0, `${item.value} has no description`);
  }
});

test("the offered verbs are the ones the command implements", () => {
  // Guards against the list drifting from the handler's switch.
  assert.deepEqual(
    VERBS.map((v) => v.value).sort(),
    ["clear", "config", "fallback", "off", "on", "preview", "reconcile", "setup", "status", "storage", "ticket"],
  );
});

test("a prefix narrows the list", () => {
  assert.deepEqual(values(completeArguments("s")).sort(), ["setup", "status", "storage"]);
  assert.deepEqual(values(completeArguments("st")).sort(), ["status", "storage"]);
  assert.deepEqual(values(completeArguments("o")).sort(), ["off", "on"]);
});

test("no match returns null rather than an empty list", () => {
  assert.equal(completeArguments("zzz"), null);
});

test("every offered completion is runnable as typed", () => {
  // pi appends no space after completing an argument, so accepting a bare
  // verb that needs one leaves a dead end with the popup closed. Verbs taking
  // an argument must therefore also be offered in complete form.
  const offered = values(completeArguments("", ["NX-1"]));
  assert.ok(offered.includes("ticket NX-1"));
});

test("argument forms are grouped under their verb", () => {
  const offered = values(completeArguments("", ["NX-1"]));
  assert.equal(offered.indexOf("ticket NX-1"), offered.indexOf("ticket") + 1);
});

test("suggestions complete as whole argument strings", () => {
  // pi matches completion values against the argument prefix, so the value
  // has to include the verb.
  assert.deepEqual(values(completeArguments("ticket ", ["NX-1234"])), ["ticket NX-1234"]);
  assert.deepEqual(values(completeArguments("ticket NX-12", ["NX-1234"])), ["ticket NX-1234"]);
  assert.equal(completeArguments("ticket NX-99", ["NX-1234"]), null);
});

test("duplicate and empty suggestions are dropped", () => {
  assert.deepEqual(values(completeArguments("ticket ", ["NX-1", "NX-1", ""])), ["ticket NX-1"]);
});

test("a ticket suggestion reads as the command it will insert", () => {
  const [item] = completeArguments("ticket ", ["NX-1234"]) ?? [];
  assert.equal(item.label, "ticket NX-1234");
  assert.equal(item.value, "ticket NX-1234");
});

// --- branch evidence ---

test("branchTicket reads a Jira key from the branch name", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-tempo-git-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init", "-q");
  git("checkout", "-q", "-b", "feature/NX-4321-add-thing");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");

  assert.equal(branchTicket(dir), "NX-4321");
});

test("branchTicket works on a branch with no commits yet", () => {
  // A freshly created feature branch has an unborn HEAD, where resolving a
  // revision fails but the branch name is perfectly well defined.
  const dir = mkdtempSync(join(tmpdir(), "pi-tempo-git-unborn-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init", "-q");
  git("checkout", "-q", "-b", "feature/NX-4321-add-thing");

  assert.equal(branchTicket(dir), "NX-4321");
});

test("branchTicket returns null on a detached HEAD", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-tempo-git-detached-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init", "-q");
  git("checkout", "-q", "-b", "feature/NX-4321-add-thing");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
  git("checkout", "-q", "--detach", "HEAD");

  assert.equal(branchTicket(dir), null);
});

test("branchTicket returns null without a key or a repository", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-tempo-git-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init", "-q");
  git("checkout", "-q", "-b", "chore/no-ticket");
  assert.equal(branchTicket(dir), null);

  assert.equal(branchTicket(mkdtempSync(join(tmpdir(), "pi-tempo-nogit-"))), null);
  assert.equal(branchTicket(""), null);
});

test("async branch lookup handles unborn, detached, missing and aborted directories", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-tempo-async-git-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init", "-q");
  git("checkout", "-q", "-b", "feature/NX-4321-async");
  assert.equal(await branchTicketAsync(dir), "NX-4321");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
  git("checkout", "-q", "--detach", "HEAD");
  assert.equal(await branchTicketAsync(dir), null);
  assert.equal(await branchTicketAsync(join(dir, "missing")), null);
  assert.equal(await branchTicketAsync(""), null);
  await assert.rejects(branchTicketAsync(dir, AbortSignal.abort()));
});
