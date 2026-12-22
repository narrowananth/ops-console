import { errorBodySchema } from '@ops-console/shared';
import { z } from 'zod';
import { recordRequest } from './browser-spans';
import { apiBase } from './environment-target';
import { randomId } from './random-id';
import { credentialHeaders } from './session';

/** The daemon answered with an error envelope; branch on `code`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Nothing answered, or something other than the daemon did (a dev proxy with no backend). */
class DaemonUnreachableError extends Error {}

export function apiGet<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
  return request('GET', path, undefined, schema);
}

/** How many items from each end of a trusted list are checked in full. */
const CHECKED_ENDS = 20;

/**
 * GET of a `{ data: [...] }` list the daemon builds from its own rows, for the few lists large enough that Zod's check of
 * every item holds the page's one thread for tens of milliseconds. The envelope and the first and last items are checked
 * in full, so a changed shape still fails at once; the items between are taken as the type says. Use it only for an item
 * schema with no `default`, `transform` or `coerce`, where a parsed item and a raw one are the same value.
 */
export async function apiGetTrustedList<T extends z.ZodType>(path: string, item: T): Promise<{ data: z.infer<T>[] }> {
  const body = await request('GET', path, undefined, z.object({ data: z.array(z.unknown()) }).loose());
  const { data } = body;
  const edge = (at: number) => item.parse(data[at]);
  for (let at = 0; at < Math.min(CHECKED_ENDS, data.length); at++) edge(at);
  for (let at = Math.max(CHECKED_ENDS, data.length - CHECKED_ENDS); at < data.length; at++) edge(at);
  return body as { data: z.infer<T>[] };
}

export function apiSend<T extends z.ZodType>(
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body: unknown,
  schema: T,
  signal?: AbortSignal,
  options?: { headers?: Record<string, string> },
): Promise<z.infer<T>> {
  return request(method, path, body, schema, undefined, signal, options?.headers);
}

/** How long a Session command waits before each resend after it got no answer. */
const COMMAND_RETRY_MS = [500, 1500, 3000];

/**
 * A Session command that starts work (send, steer, edit, fan-out, approve, answer): it carries a Command id, and a
 * request that got no answer is sent again with the same id, so the daemon runs it once and answers the resend with the
 * first answer. Any answer from the daemon, a refusal included, is final.
 */
export async function apiCommand<T extends z.ZodType>(
  path: string,
  body: object | undefined,
  schema: T,
  commandId: string = randomId(),
): Promise<z.infer<T>> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request('POST', path, { ...body, command_id: commandId }, schema);
    } catch (error) {
      const wait = COMMAND_RETRY_MS[attempt];
      if (!(error instanceof DaemonUnreachableError) || wait === undefined) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/** GET on this console itself, whichever environment the tab shows: the switcher's own reads. */
export function localGet<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
  return request('GET', path, undefined, schema, undefined, undefined, undefined, undefined, true);
}

/** A change on this console itself, whichever environment the tab shows: linking, renaming, unlinking. */
export function localSend<T extends z.ZodType>(
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body: unknown,
  schema: T,
): Promise<z.infer<T>> {
  return request(method, path, body, schema, undefined, undefined, undefined, undefined, true);
}

/** Sends a file as the raw request body, as `type`: POST adds it, PUT puts it in place of the one there. */
export function apiUpload<T extends z.ZodType>(
  path: string,
  file: Blob,
  schema: T,
  { method = 'POST', type = 'application/octet-stream' }: { method?: 'POST' | 'PUT'; type?: string } = {},
): Promise<z.infer<T>> {
  return request(method, path, undefined, schema, file, undefined, undefined, type);
}

/** GETs a file the daemon serves, such as an attached screenshot, as bytes. */
export async function apiBlob(path: string): Promise<Blob> {
  let response: Response;
  try {
    const url = `${apiBase()}${path}`;
    response = await fetch(url, { headers: await credentialHeaders('GET', url) });
  } catch {
    throw new DaemonUnreachableError('no answer from the daemon');
  }
  if (response.ok) return response.blob();
  const error = errorBodySchema.safeParse(await response.json().catch(() => undefined));
  if (!error.success) throw new DaemonUnreachableError(`HTTP ${response.status} without an error body`);
  throw new ApiError(response.status, error.data.error.code, error.data.error.message);
}

async function request<T extends z.ZodType>(
  method: string,
  path: string,
  json: unknown,
  schema: T,
  file?: Blob,
  signal?: AbortSignal,
  extraHeaders?: Record<string, string>,
  fileType = 'application/octet-stream',
  local = false,
): Promise<z.infer<T>> {
  let response: Response;
  const startMs = Date.now();
  const url = `${apiBase(local)}${path}`;
  const credential = await credentialHeaders(method, url);
  try {
    response = await fetch(url, {
      method,
      signal,
      headers: {
        ...credential,
        ...extraHeaders,
        ...(file !== undefined
          ? { 'Content-Type': fileType }
          : json === undefined
            ? {}
            : { 'Content-Type': 'application/json' }),
      },
      body: file ?? (json === undefined ? undefined : JSON.stringify(json)),
    });
  } catch (error) {
    // A request the caller stopped is theirs to read, not a daemon that went quiet.
    if (signal?.aborted) throw error;
    recordRequest(method, path, startMs, 'no answer');
    throw new DaemonUnreachableError('no answer from the daemon');
  }
  recordRequest(method, path, startMs, response.status >= 500 ? `HTTP ${response.status}` : null);
  if (response.status === 204) return schema.parse(undefined);
  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok) return schema.parse(body);
  const error = errorBodySchema.safeParse(body);
  if (!error.success) throw new DaemonUnreachableError(`HTTP ${response.status} without an error body`);
  throw new ApiError(response.status, error.data.error.code, error.data.error.message);
}
