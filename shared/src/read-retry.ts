/** Automatic read retries. Set false to disable, or shorten the cumulative waiting budget. */
export type ReadRetryPolicy = false | { maxWaitMs?: number; deadlineMs?: number };

function delayFor(response: Response, attempt: number): number | undefined {
  const value = response.headers.get("retry-after");
  if (value === null)
    return response.status === 503
      ? Math.floor((1 + Math.random()) * 250 * 2 ** attempt)
      : undefined;
  if (/^\d+$/u.test(value)) return Number(value) * 1000;
  // Date.parse also accepts non-HTTP values such as negative numbers and partial dates.
  if (
    !/^(?:[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4})$/u.test(
      value
    )
  )
    return undefined;
  const date = Date.parse(value.endsWith("GMT") ? value : value + " GMT");
  if (!Number.isFinite(date)) return undefined;
  if (value.length === 29 && new Date(date).toUTCString() !== value) return undefined;
  return Math.max(0, date - Date.now());
}

function wait(delay: number, signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, delay);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export class ReadBudget {
  private readonly state: { attempts: number; waited: number };
  private readonly waitLimit: number;
  private readonly deadline: number;
  constructor(policy?: ReadRetryPolicy, parent?: ReadBudget) {
    this.state = parent?.state ?? { attempts: 0, waited: 0 };
    const limit = policy === false ? 0 : (policy?.maxWaitMs ?? 30000);
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw new RangeError("maxWaitMs must be a nonnegative integer");
    this.waitLimit = Math.min(policy === false ? -1 : limit, parent?.waitLimit ?? 30000);
    const deadline = policy === false ? undefined : policy?.deadlineMs;
    if (deadline !== undefined && !Number.isSafeInteger(deadline))
      throw new RangeError("deadlineMs must be a Unix timestamp in milliseconds");
    this.deadline = Math.min(deadline ?? Infinity, parent?.deadline ?? Infinity);
  }
  // Only coalesce requests with the same remaining retry allowance.
  flightKey(): string {
    return [this.waitLimit - this.state.waited, this.state.attempts, this.deadline].join("/");
  }
  async send(dispatch: () => Promise<Response>, signal?: AbortSignal | null): Promise<Response> {
    signal?.throwIfAborted();
    let response = await dispatch();
    while (
      (response.status === 429 || response.status === 503) &&
      this.state.attempts < 3 &&
      this.waitLimit >= 0
    ) {
      const delay = delayFor(response, this.state.attempts);
      if (
        delay === undefined ||
        delay > this.waitLimit - this.state.waited ||
        Date.now() + delay >= this.deadline
      )
        return response;
      this.state.attempts++;
      this.state.waited += delay;
      try {
        if (delay > 0) await wait(delay, signal);
        signal?.throwIfAborted();
        if (Date.now() >= this.deadline) return response;
      } catch (error) {
        void response.body?.cancel().catch(() => undefined);
        throw error;
      }
      void response.body?.cancel().catch(() => undefined);
      response = await dispatch();
    }
    return response;
  }
}
