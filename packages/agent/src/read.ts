import { AsyncLocalStorage } from "node:async_hooks";
import { ReadBudget, type ReadRetryPolicy } from "../../../shared/src/read-retry.js";

const operation = new AsyncLocalStorage<ReadBudget>();
export function budget(policy?: ReadRetryPolicy): ReadBudget {
  return new ReadBudget(policy, operation.getStore());
}
export function inRead<T>(read: ReadBudget, fn: () => T): T {
  return operation.run(read, fn);
}
export function sendRead(
  dispatch: () => Promise<Response>,
  signal?: AbortSignal | null
): Promise<Response> {
  const read = operation.getStore();
  return read === undefined ? dispatch() : read.send(dispatch, signal);
}

// Resume each lazy page inside the operation without leaking its budget into consumer code.
export async function* readPages<T>(
  pages: AsyncGenerator<T>,
  policy?: ReadRetryPolicy
): AsyncGenerator<T> {
  const read = budget(policy);
  try {
    for (;;) {
      const page = await inRead(read, () => pages.next());
      if (page.done) return;
      yield page.value;
    }
  } finally {
    await pages.return(undefined);
  }
}
