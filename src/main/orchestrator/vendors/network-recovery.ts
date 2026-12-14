/** Offline hints come only from the desktop chat window, never from a remote Web visitor.
 * They expire so a closed or suspended window cannot permanently stall headless work. */
const OFFLINE_GRACE_MS = 90_000;
let offlineUntil = 0;
const waiting = new Set<() => void>();

export function reportDesktopNetwork(online: boolean): void {
  if (!online) {
    offlineUntil = Date.now() + OFFLINE_GRACE_MS;
    return;
  }
  offlineUntil = 0;
  for (const wake of [...waiting]) wake();
}

export function networkRetryDelay(backoff: number, remaining = Infinity): number {
  const grace = Math.min(offlineUntil - Date.now(), remaining - 1_000);
  return Math.ceil(Math.max(backoff, grace));
}

/** No connectivity probes. Online only wakes existing waits and never starts a new request by itself. */
export function waitForNetworkRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = () => {
      clearTimeout(timer);
      waiting.delete(wake);
      signal?.removeEventListener("abort", abort);
    };
    const wake = () => { cleanup(); resolve(); };
    const abort = () => { cleanup(); reject(signal?.reason); };
    timer = setTimeout(wake, delayMs);
    waiting.add(wake);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
