import { createHash, randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { z } from 'zod';

export type ReferenceResource = 'carriers' | 'locations';

export interface ReferenceCacheStore {
  readonly isReady: boolean;
  get(key: string, signal: AbortSignal): Promise<string | null>;
  set(key: string, value: string, options: { EX: number; NX?: true }, signal: AbortSignal): Promise<string | null>;
}

export class ReferenceCache {
  constructor(
    private readonly store: ReferenceCacheStore,
    private readonly options: { namespace: string; ttlSeconds: number; timeoutMs: number },
    private readonly logger: Logger,
  ) {}

  private async attempt<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    if (!this.store.isReady || this.options.ttlSeconds === 0) return undefined;
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        operation(controller.signal),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('Cache operation timed out'));
          }, this.options.timeoutMs);
        }),
      ]);
    } catch (error) {
      this.logger.warn({ err: error }, 'Reference cache unavailable; using PostgreSQL');
      return undefined;
    } finally { clearTimeout(timer); }
  }

  private generationKey(resource: ReferenceResource, scope: string) {
    return `${this.options.namespace}:${resource}:${scope}:generation`;
  }

  private async generation(resource: ReferenceResource, scope: string, signal: AbortSignal) {
    const key = this.generationKey(resource, scope);
    let generation = await this.store.get(key, signal);
    if (generation === null) {
      const candidate = randomUUID();
      const saved = await this.store.set(key, candidate, { EX: this.options.ttlSeconds * 2, NX: true }, signal);
      generation = saved === 'OK' ? candidate : await this.store.get(key, signal);
    }
    // Random generations prevent old pages becoming reachable after eviction or expiry.
    return z.uuid().parse(generation);
  }

  async remember<T>(input: {
    resource: ReferenceResource;
    organizationId: string;
    filter: Readonly<Record<string, unknown>>;
    schema: z.ZodType<T>;
    load: () => Promise<T>;
  }): Promise<T> {
    const cached = await this.attempt(async (signal) => {
      const shared = await this.generation(input.resource, 'shared', signal);
      const owned = await this.generation(input.resource, input.organizationId, signal);
      const canonical = Object.entries(input.filter).filter(([, value]) => value !== undefined)
        .sort(([left], [right]) => left.localeCompare(right));
      const hash = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
      const key = `${this.options.namespace}:${input.resource}:${input.organizationId}:${shared}:${owned}:${hash}`;
      const raw = await this.store.get(key, signal);
      if (raw === null) return { key };
      try {
        return { key, hit: { value: input.schema.parse(JSON.parse(raw)) } };
      } catch {
        this.logger.warn('Invalid reference cache entry; reloading from PostgreSQL');
        return { key };
      }
    });
    if (cached?.hit) return cached.hit.value;

    // Database failures propagate and are never cached as empty results.
    const result = await input.load();
    if (cached) {
      await this.attempt((signal) => this.store.set(cached.key, JSON.stringify(result), {
        EX: this.options.ttlSeconds,
      }, signal));
    }
    return result;
  }

  async invalidate(resource: ReferenceResource, organizationId: string): Promise<void> {
    await this.rotate(resource, organizationId);
  }

  // Shared catalog mutations must call this after committing to invalidate every tenant.
  async invalidateShared(resource: ReferenceResource): Promise<void> {
    await this.rotate(resource, 'shared');
  }

  private async rotate(resource: ReferenceResource, scope: string): Promise<void> {
    await this.attempt((signal) => this.store.set(this.generationKey(resource, scope), randomUUID(), {
      EX: this.options.ttlSeconds * 2,
    }, signal));
  }
}
