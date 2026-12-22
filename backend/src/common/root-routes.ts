import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Handlers outside `/api` that a feature module adds, such as `/mcp` and the OAuth routes (docs/specs/mcp-policy.md).
 * The daemon mounts `handler()` on both ports after the HTTP guard and before the built UI, so they never fall back to
 * `index.html`; each answers its own paths and passes the rest on.
 */
export class RootRoutes {
  private readonly handlers: RequestHandler[] = [];

  add(handler: RequestHandler): void {
    this.handlers.push(handler);
  }

  handler(): RequestHandler {
    return (request: Request, response: Response, next: NextFunction) => {
      const run = (at: number, error?: unknown): void => {
        const handler = this.handlers[at];
        if (error !== undefined || handler === undefined) {
          next(error);
          return;
        }
        void Promise.resolve(handler(request, response, (failed?: unknown) => run(at + 1, failed))).catch(next);
      };
      run(0);
    };
  }
}
