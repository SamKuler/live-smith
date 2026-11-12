/** Shared cancellation check for the extension host and browser clients. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if ('reason' in signal) throw signal.reason;
  throw new Error('Operation aborted.');
}
