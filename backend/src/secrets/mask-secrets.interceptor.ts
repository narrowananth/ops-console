import { Readable } from 'node:stream';
import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { API_PREFIX } from '@ops-console/shared';
import type { Request } from 'express';
import { catchError, map, type Observable, throwError } from 'rxjs';
import { ApiError } from '../common/errors';
import { maskJsonValue, maskSecrets } from './secret-values';

/** Routes that hand a secret to the console's own processes: the Hosted bridge's access token. */
const FOR_PROCESSES = new Set([`/${API_PREFIX}/mcp-servers/:name/bridge-token`]);

/** Masks the secret values in every answer and error message; a file or stream goes out as it is. */
@Injectable()
export class MaskSecretsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const route: string | undefined = context.switchToHttp().getRequest<Request>().route?.path;
    if (route !== undefined && FOR_PROCESSES.has(route)) return next.handle();
    return next.handle().pipe(
      map(maskBody),
      catchError((error: unknown) => throwError(() => maskError(error))),
    );
  }
}

function maskBody(body: unknown): unknown {
  if (typeof body === 'string') return maskSecrets(body);
  if (body instanceof StreamableFile || body instanceof Readable || body instanceof Uint8Array) return body;
  return maskJsonValue(body);
}

function maskError(error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  const message = maskSecrets(error.message);
  return message === error.message ? error : new ApiError(error.status, error.code, message);
}
