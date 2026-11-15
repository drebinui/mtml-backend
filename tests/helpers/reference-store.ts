import type { ReferenceCacheStore } from '../../src/cache/reference-cache';

export class MemoryReferenceStore implements ReferenceCacheStore {
  isReady = true;
  readonly entries = new Map<string, { value: string; expiresAt: number }>();

  async get(key: string, signal: AbortSignal): Promise<string | null> {
    signal.throwIfAborted();
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= Date.now()) { this.entries.delete(key); return null; }
    return entry.value;
  }

  async set(key: string, value: string, options: { EX: number; NX?: true }, signal: AbortSignal): Promise<string | null> {
    signal.throwIfAborted();
    const entry = this.entries.get(key);
    if (options.NX && entry && entry.expiresAt > Date.now()) return null;
    this.entries.set(key, { value, expiresAt: Date.now() + options.EX * 1000 });
    return 'OK';
  }
}
