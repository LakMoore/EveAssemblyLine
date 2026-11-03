import { AsyncLocalStorage } from "node:async_hooks";

const requestReads = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

/** Reuses reads only within one server operation; nested providers share the same scope. */
export function withStorageReadCache<T>(work: () => Promise<T>): Promise<T> {
  return requestReads.getStore() ? work() : requestReads.run(new Map(), work);
}

/** Coalesces concurrent reads while returning independent values to mutable consumers. */
export async function readStorageValue<T>(
  key: string,
  load: () => Promise<T>,
  fresh = false,
): Promise<T> {
  const reads = requestReads.getStore();
  if (!reads) return load();
  if (fresh) reads.delete(key);
  let pending = reads.get(key) as Promise<T> | undefined;
  if (!pending) {
    pending = Promise.resolve().then(load);
    reads.set(key, pending);
  }
  try {
    return structuredClone(await pending);
  }
  catch (error) {
    if (reads.get(key) === pending) reads.delete(key);
    throw error;
  }
}

/** Invalidates derived reads after any durable mutation in the current operation. */
export function invalidateStorageReads(): void {
  requestReads.getStore()?.clear();
}
