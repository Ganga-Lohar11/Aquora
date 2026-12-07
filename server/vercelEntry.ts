import type { IncomingMessage, ServerResponse } from 'node:http';
import { initDatabaseAsync } from './db/database.ts';
import { createApiApp } from './appFactory.ts';

let appPromise: Promise<ReturnType<typeof createApiApp>> | null = null;

function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const db = await initDatabaseAsync();
      return createApiApp(db);
    })();
  }
  return appPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    // Reconstruct original /api/... path when Vercel rewrites /api/(.*) -> /api/index?__vpath=$1
    if (typeof req.url === 'string' && req.url.startsWith('/api/index')) {
      const parsed = new URL(req.url, 'http://localhost');
      const vpath = parsed.searchParams.get('__vpath');
      if (vpath !== null) {
        parsed.searchParams.delete('__vpath');
        const qs = parsed.searchParams.toString();
        req.url = `/api/${vpath}${qs ? `?${qs}` : ''}`;
      } else {
        const orig = req.headers['x-vercel-original-url'] ?? req.headers['x-matched-path'];
        if (typeof orig === 'string' && orig.startsWith('/api/v1')) {
          req.url = orig;
        }
      }
    }
    const app = await getApp();
    return app(req as any, res as any);
  } catch (err) {
    appPromise = null;
    const msg = err instanceof Error ? err.message : String(err);
    console.error('AQUORA Vercel handler error:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: `Server initialization failed: ${msg}` }));
  }
}
