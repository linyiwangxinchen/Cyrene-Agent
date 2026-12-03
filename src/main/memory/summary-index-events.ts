/** File commits remain successful even when a derived-index observer fails. */
export interface SummaryIndexFileEvent {
  filePath: string;
  allowedRoot: string;
  kind: "write" | "delete";
}

const listeners = new Set<(event: SummaryIndexFileEvent) => void | Promise<void>>();

export function subscribeSummaryIndexEvents(listener: (event: SummaryIndexFileEvent) => void | Promise<void>): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifySummaryIndexFile(event: SummaryIndexFileEvent): void {
  for (const listener of listeners) {
    try { void Promise.resolve(listener(event)).catch(() => undefined); }
    catch { /* The authoritative file was already committed. Background repair retries. */ }
  }
}
