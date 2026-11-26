/** One background calculation at a time, with latest-request-wins publication. */
export function createStatusRefresh<T>(
  compute: (input: T, signal: AbortSignal) => Promise<string | undefined>,
  publish: (input: T, text: string | undefined) => void,
  delayMs = 75,
) {
  let version = 0;
  let stopped = false;
  let pending: { input: T; version: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let controller: AbortController | undefined;

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (delay: number) => {
    if (timer || running || stopped) return;
    timer = setTimeout(start, delay);
    timer.unref();
  };
  const start = () => {
    clearTimer();
    if (running || !pending || stopped) return;
    const request = pending;
    pending = undefined;
    controller = new AbortController();
    const signal = controller.signal;
    running = (async () => {
      let text: string | undefined;
      try { text = await compute(request.input, signal); }
      catch { /* Clear unreadable status; never reject into the host. */ }
      if (!stopped && version === request.version) {
        try { publish(request.input, text); } catch { /* A stale UI is harmless. */ }
      }
    })().finally(() => {
      running = undefined;
      controller = undefined;
      if (pending) schedule(delayMs);
    });
  };
  const request = (input: T, delay = delayMs) => {
    if (stopped) return;
    pending = { input, version: ++version };
    controller?.abort();
    schedule(delay);
  };

  return {
    request,
    async flush(input: T): Promise<void> {
      request(input, 0);
      while (!stopped && (pending || running)) {
        clearTimer();
        start();
        await running;
      }
    },
    async stop(): Promise<void> {
      stopped = true;
      version++;
      pending = undefined;
      clearTimer();
      controller?.abort();
      await running;
    },
  };
}
