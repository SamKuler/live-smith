/** Shared cancellation check for the extension host and browser clients. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if ('reason' in signal) throw signal.reason;
  throw new Error('Operation aborted.');
}

/** Cancels only this caller's wait; ownership of the operation stays unchanged. */
export function waitForPromiseWithSignal<T>(
  operation: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) {
    // The operation already exists even when this caller cannot wait for it.
    // Own its rejection so a late failure cannot escape as an unhandled promise.
    void operation.catch(() => undefined);
    try {
      throwIfAborted(signal);
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      cleanup();
      try {
        throwIfAborted(signal);
      } catch (error) {
        reject(error);
      }
    };
    const cleanup = (): void => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}
