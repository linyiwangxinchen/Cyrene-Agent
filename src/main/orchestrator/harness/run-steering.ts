/** One gate per run. Only a committed instruction can invalidate a model draft.
 *  Never hand this signal to a tool, persistence operation or the run itself. */
export class RunSteering {
  private generation = new AbortController();
  private tail?: Promise<void>;
  private closed = false;
  private readonly accepted = new Map<string, string | undefined>();

  get signal(): AbortSignal { return this.generation.signal; }

  close(): void { this.closed = true; }

  /** Await any admissions already in progress before dispatch or settlement. */
  async flush(): Promise<void> {
    while (this.tail) await this.tail;
  }

  get writing(): boolean { return !!this.tail; }

  submit<T extends { ok: boolean }>(
    id: string, text: string | undefined, write: () => Promise<T>, receipt: () => Promise<T>,
  ): Promise<T | { ok: false; error: string }> {
    if (this.closed) return Promise.resolve({ ok: false, error: "no-active-run" });
    const commit = async () => {
      if (this.accepted.has(id)) {
        if (this.accepted.get(id) !== text) return { ok: false as const, error: "duplicate-id" };
        return receipt();
      }
      const result = await write();
      if (result.ok) {
        this.accepted.set(id, text);
        const previous = this.generation;
        this.generation = new AbortController();
        previous.abort();
      }
      return result;
    };
    const result = this.tail ? this.tail.then(commit) : commit();
    const done = () => { if (this.tail === tail) this.tail = undefined; };
    const tail = result.then(done, done);
    this.tail = tail;
    return result;
  }
}
