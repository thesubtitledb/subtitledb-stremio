/**
 * The addon's HTTP server, on Bun. The routes are in addon.ts.
 *
 * API_INTERNAL is where the API answers on the private network, and API_HOSTS the public
 * hosts it answers for. Without API_INTERNAL the addon asks API_BASE over the internet.
 */

import { route } from './addon.js';
import { error } from './http.js';
import { internalFetch } from './internal.js';

/** The part of Bun used here, so the types of the whole runtime are not a dependency. */
declare const Bun: {
  env: Record<string, string | undefined>;
  file(path: string): Blob;
  serve(options: { port: number; idleTimeout: number; fetch(req: Request): Promise<Response> }): {
    stop(): Promise<void>;
  };
};
declare const process: { on(event: string, fn: () => void): void; exit(code: number): never };

const API_BASE = Bun.env.API_BASE ?? 'https://api.thesubtitledb.org';
const ADDON_BASE = Bun.env.ADDON_BASE ?? 'https://api.thesubtitledb.org/integrations/stremio';
const key = Bun.env.SDB_API_KEY;
const env = { API_BASE, ADDON_BASE, ...(key ? { SDB_API_KEY: key } : {}) };
const origin = Bun.env.API_INTERNAL;
const hosts = (Bun.env.API_HOSTS ?? 'api.thesubtitledb.org,files.thesubtitledb.org').split(',');

const LOGO = `${new URL(ADDON_BASE).pathname}/logo.png`;
const logo = await Bun.file(Bun.env.LOGO ?? 'public/logo.png').arrayBuffer();

const server = Bun.serve({
  port: Number(Bun.env.PORT ?? 8080),
  // Longer than the tunnel keeps an idle connection, so it never sends on a closed one.
  idleTimeout: 120,
  async fetch(req) {
    try {
      if (new URL(req.url).pathname === LOGO && (req.method === 'GET' || req.method === 'HEAD')) {
        return new Response(logo, {
          headers: {
            'content-type': 'image/png',
            'cache-control': 'public, max-age=86400',
            'access-control-allow-origin': '*',
          },
        });
      }
      return await route(req, env, {
        fetch: origin ? internalFetch(req.headers, { origin, hosts }) : undefined,
      });
    } catch (err) {
      console.error(err);
      return error(500, 'internal error');
    }
  },
});

// Requests in flight finish; the container's stop grace period is longer than any of them.
process.on('SIGTERM', () => {
  server.stop().then(() => process.exit(0));
});
