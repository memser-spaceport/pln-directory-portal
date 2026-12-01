export type RedisReply<T> = (error: Error | null, value: T) => void;

/**
 * The cache store uses Redis 3. Its commands return `true` when queued and pass the reply to a callback.
 * A promise-style client (tests, Redis 4) returns the reply instead. `redisReply` accepts both.
 * Shared by the MCP limits and the LabOS agent chat limit (LAB-3358).
 */
export function redisReply<T>(invoke: (callback: RedisReply<T>) => unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, value?: T) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value as T);
    };
    let result: unknown;
    try {
      result = invoke((error, value) => finish(error, value));
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (result && typeof (result as Promise<T>).then === 'function') {
      (result as Promise<T>).then(
        (value) => finish(null, value),
        (error: unknown) => finish(error instanceof Error ? error : new Error(String(error)))
      );
    }
  });
}
