export class LifecycleTimeoutError extends Error {
  readonly code = 'LIFECYCLE_TIMEOUT';

  constructor() {
    super('Lifecycle operation timed out');
    this.name = 'LifecycleTimeoutError';
  }
}

export async function withTimeout(
  operation: () => Promise<void>, timeoutMs: number, signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new Error('Startup cancelled');
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new LifecycleTimeoutError()), timeoutMs);
        if (signal) {
          onAbort = () => reject(new Error('Startup cancelled'));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
      Promise.resolve().then(operation),
    ]);
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}
