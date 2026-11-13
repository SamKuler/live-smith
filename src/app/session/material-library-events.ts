import { isStorageCommitOutcomeUnknownError } from "../../storage/persistence.js";
import { storageScopeKey } from "../../storage/scope.js";

const listenersByStorage = new Map<string | symbol, Set<() => void>>();

export function subscribeMaterialLibraryInvalidations(
  storageDirectory: string | undefined,
  listener: () => void,
): () => void {
  const key = storageScopeKey(storageDirectory);
  const listeners = listenersByStorage.get(key) ?? new Set();
  listeners.add(listener);
  listenersByStorage.set(key, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) listenersByStorage.delete(key);
  };
}

/** Publish after the storage operation settles, including an unacknowledged commit. */
export async function mutateMaterialLibrary<T>(storageDirectory: string, operation: () => Promise<T>): Promise<T> {
  let invalidated = false;
  try {
    const result = await operation();
    invalidated = true;
    return result;
  } catch (error) {
    invalidated = isStorageCommitOutcomeUnknownError(error);
    throw error;
  } finally {
    if (invalidated) for (const listener of [...(listenersByStorage.get(storageScopeKey(storageDirectory)) ?? [])]) {
      try { listener(); } catch { /* A notification failure cannot change the storage outcome. */ }
    }
  }
}
