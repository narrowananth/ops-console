import { API_PREFIX, ScanStatus, SessionState, type WsEvent } from '@ops-console/shared';
import type { NextFunction, Request, Response } from 'express';
import { HEAP_DELTA, SpanKind, type TraceSpans } from './trace-spans';

/** The tab's own polling, kept out of what it shows. */
const DIAGNOSTICS_PATH = `/${API_PREFIX}/diagnostics`;

/**
 * Records a span per `/api` request, named by method and route pattern, never by the address: ids and queries stay
 * out. A 5xx is a failure with the error code the error filter answered; a connection closed before the answer is
 * `aborted`. Each span carries how much the heap grew while it ran.
 */
export function requestSpans(spans: TraceSpans) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const path = request.path;
    if (!path.startsWith(`/${API_PREFIX}/`) || path.startsWith(DIAGNOSTICS_PATH)) {
      next();
      return;
    }
    const startMs = Date.now();
    const heapBefore = process.memoryUsage().heapUsed;
    response.once('close', () => {
      const route = request.route as { path?: unknown } | undefined;
      const pattern = typeof route?.path === 'string' ? `${request.baseUrl}${route.path}` : `/${API_PREFIX}/*`;
      const finished = response.writableFinished;
      const status = response.statusCode;
      const code = (response.locals as { errorCode?: unknown }).errorCode;
      spans.record({
        name: `${request.method} ${pattern}`,
        kind: SpanKind.Http,
        startMs,
        endMs: Date.now(),
        attributes: {
          'http.request.method': request.method,
          'http.route': pattern,
          'http.response.status_code': status,
          // Heap growth while the request ran: other work in the same window counts too, so read it across many.
          [HEAP_DELTA]: process.memoryUsage().heapUsed - heapBefore,
        },
        failure: !finished ? 'aborted' : status >= 500 ? (typeof code === 'string' ? code : `HTTP ${status}`) : null,
      });
    });
    next();
  };
}

/**
 * Records a span per agent run, from its Session going `working` to `session.finished`, and per Monitor Scan, from
 * `scan.started` to `scan.finished`. Fed every event the hub sends.
 */
export function eventSpans(spans: TraceSpans): (event: WsEvent) => void {
  const runs = new Map<string, number>();
  const scans = new Map<string, { startMs: number; serviceId: string | null }>();
  return (event) => {
    const now = Date.now();
    switch (event.event) {
      case 'session.updated':
        if (event.data.state === SessionState.Working && !runs.has(event.data.session_id)) {
          runs.set(event.data.session_id, now);
        }
        return;
      case 'session.finished': {
        const startMs = runs.get(event.data.session_id);
        runs.delete(event.data.session_id);
        spans.record({
          name: 'run',
          kind: SpanKind.Run,
          startMs: startMs ?? now,
          endMs: now,
          attributes: { 'session.id': event.data.session_id, 'run.started_by': event.data.started_by },
          failure: event.data.status === 'failed' ? (event.data.error_code ?? 'failed') : null,
        });
        return;
      }
      case 'scan.started':
        scans.set(event.data.scan_id, { startMs: now, serviceId: event.data.service_id });
        return;
      case 'scan.finished': {
        const started = scans.get(event.data.scan_id);
        scans.delete(event.data.scan_id);
        const ok = event.data.status === ScanStatus.Ok || event.data.status === ScanStatus.Cancelled;
        spans.record({
          name: 'scan',
          kind: SpanKind.Scan,
          startMs: started?.startMs ?? now,
          endMs: now,
          attributes: {
            'scan.id': event.data.scan_id,
            'scan.status': event.data.status,
            ...(started?.serviceId ? { 'service.id': started.serviceId } : {}),
          },
          failure: ok ? null : (event.data.error_code ?? event.data.status),
        });
        return;
      }
      default:
        return;
    }
  };
}
