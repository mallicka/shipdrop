import app from './app.js';
import type { RuntimeEnv } from './lib/env.js';

export default {
  fetch(
    request: Request,
    env: Record<string, unknown> | undefined,
    executionCtx?: unknown
  ): Response | Promise<Response> {
    return app.fetch(
      request,
      (env ?? {}) as unknown as RuntimeEnv,
      executionCtx as never
    );
  },
};
