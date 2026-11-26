import { test } from "node:test";
import assert from "node:assert/strict";
import { createStatusRefresh } from "../src/status-refresh.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("requests defer calculation and collapse a burst into one latest snapshot", async () => {
  const calls: number[] = [];
  const published: string[] = [];
  const status = createStatusRefresh<number>(async (input) => {
    calls.push(input);
    return String(input);
  }, (_input, text) => published.push(text!));
  status.request(1);
  status.request(2);
  assert.deepEqual(calls, [], "event callbacks must not perform the calculation");
  await status.flush(3);
  assert.deepEqual(calls, [3]);
  assert.deepEqual(published, ["3"]);
  await status.stop();
});

test("in-flight refreshes are serialized and stale results cannot overwrite new state", async () => {
  const started = deferred<void>();
  const release = deferred<string>();
  const calls: number[] = [];
  const published: string[] = [];
  const status = createStatusRefresh<number>(async (input) => {
    calls.push(input);
    if (input === 1) {
      started.resolve();
      return release.promise;
    }
    return String(input);
  }, (_input, text) => published.push(text!));
  const flush = status.flush(1);
  await started.promise;
  status.request(2);
  status.request(3);
  assert.deepEqual(calls, [1]);
  release.resolve("obsolete");
  await flush;
  assert.deepEqual(calls, [1, 3]);
  assert.deepEqual(published, ["3"]);
  await status.stop();
});

test("shutdown cancels pending work before it starts", async () => {
  let calls = 0;
  const status = createStatusRefresh<number>(async () => { calls++; return "value"; }, () => assert.fail("stale publication"));
  status.request(1);
  await status.stop();
  status.request(2);
  await status.flush(3);
  await status.stop();
  assert.equal(calls, 0);
});

test("shutdown aborts active I/O and prevents publication into a closed session", async () => {
  const started = deferred<void>();
  let observedAbort = false;
  const status = createStatusRefresh<number>(async (_input, signal) => {
    started.resolve();
    return new Promise<string>((resolve) => signal.addEventListener("abort", () => {
      observedAbort = true;
      resolve("stale");
    }, { once: true }));
  }, () => assert.fail("closed UI must not receive results"));
  const flush = status.flush(1);
  await started.promise;
  await status.stop();
  await flush;
  assert.equal(observedAbort, true);
});

test("calculation errors clear stale status and never reject into event handlers", async () => {
  const published: (string | undefined)[] = [];
  const status = createStatusRefresh<number>(async () => { throw new Error("unreadable store"); },
    (_input, text) => published.push(text));
  await assert.doesNotReject(status.flush(1));
  assert.deepEqual(published, [undefined]);
  await status.stop();
});

test("request returns before calculation and coalesces a burst", async () => {
  const calls: number[] = [];
  const outputs: string[] = [];
  const status = createStatusRefresh<number>(async (input) => { calls.push(input); return String(input); },
    (_input, text) => outputs.push(text!), 0);
  status.request(1);
  status.request(2);
  assert.deepEqual(calls, [], "calculation must not run in the lifecycle handler");
  await status.flush(3);
  assert.deepEqual(calls, [3]);
  assert.deepEqual(outputs, ["3"]);
  await status.stop();
});

test("background requests eventually publish without an explicit flush", async (t) => {
  let text: string | undefined;
  const status = createStatusRefresh<number>(async () => "ready", (_input, value) => { text = value; }, 0);
  status.request(1);
  await t.waitFor(() => text === "ready");
  await status.stop();
});

test("activity during I/O suppresses stale output and computes the latest request", async () => {
  let release!: (value: string) => void;
  const calls: number[] = [], outputs: string[] = [];
  const status = createStatusRefresh<number>(async (input) => {
    calls.push(input);
    if (input === 1) return new Promise<string>((resolve) => { release = resolve; });
    return String(input);
  }, (_input, text) => outputs.push(text!));
  const flushing = status.flush(1);
  status.request(2);
  status.request(3);
  release("stale");
  await flushing;
  assert.deepEqual(calls, [1, 3]);
  assert.deepEqual(outputs, ["3"]);
  await status.stop();
});

test("publication errors are contained and subsequent refreshes still work", async () => {
  let published = 0;
  const status = createStatusRefresh<number>(async () => "value", () => { published++; throw new Error("UI gone"); });
  await status.flush(1);
  await status.flush(2);
  assert.equal(published, 2);
  await status.stop();
});
