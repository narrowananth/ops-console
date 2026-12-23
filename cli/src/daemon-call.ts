import type { Runtime } from '@ops-console/shared';
import { z } from 'zod';

const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

type Answer<T> = { ok: true; data: T } | { ok: false; message: string };

/** One call to the daemon with the session token (ADR 0003). */
export async function call<T extends z.ZodType>(
  runtime: Runtime,
  method: string,
  path: string,
  schema: T | null,
  body?: unknown,
): Promise<Answer<z.infer<T>>> {
  const response = await fetch(`http://127.0.0.1:${runtime.port}/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${runtime.token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    // A work command may wait on the daemon for seconds.
    signal: AbortSignal.timeout(60_000),
  });
  const json: unknown = response.status === 204 ? null : await response.json().catch(() => null);
  if (response.ok) {
    if (schema === null) return { ok: true, data: undefined as z.infer<T> };
    const parsed = schema.safeParse((json as { data?: unknown } | null)?.data);
    return parsed.success
      ? { ok: true, data: parsed.data }
      : { ok: false, message: 'the daemon answered something unexpected' };
  }
  const error = errorSchema.safeParse(json);
  return { ok: false, message: error.success ? error.data.error.message : `the daemon answered ${response.status}` };
}
