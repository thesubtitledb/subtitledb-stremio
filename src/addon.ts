/**
 * The addon, as four GET routes.
 *
 * There is no stremio-addon-sdk here on purpose: the protocol is a manifest, a
 * resource route and CORS, and the SDK is a Node HTTP server that would have to be
 * fitted to this server to answer with three JSON documents.
 *
 * The fourth route is this addon's own. Stremio renders SubRip and WebVTT; the corpus
 * is mostly SubRip with a long tail of SubStation Alpha, and /get serves what is
 * stored. So subtitle URLs point back here, at /s/:id.vtt, and the bytes are converted
 * on the way through. Cloudflare keeps the answers for as long as their Cache-Control says.
 */

import { bundleItems, fetchSubtitle, fileId, type LookupResult, lookupAll } from './api.js';
import { decodeConfig } from './config.js';
import { error, html, json, preflight, withCors } from './http.js';
import { toStremioLang } from './languages.js';
import { configurePage, manifest } from './manifest.js';
import {
  capPerLanguage,
  dropExcluded,
  dropStyled,
  filterLanguages,
  mostSubtitled,
  order,
} from './order.js';
import { parseAddonPath, parseContentId, parseExtra } from './stremio.js';
import type { BundleSubtitle, Env, StremioSubtitle } from './types.js';
import { ConvertError, toVtt } from './upstream/convert.js';

/** How long each kind of answer stays fresh. */
const CACHE = {
  /** The manifest never changes between deploys. */
  manifest: 3600,
  /** A title gains subtitles slowly, and Stremio re-asks on every play. */
  lookup: 1800,
  /** A miss is cheap to re-check and might be a title we ingested since. */
  empty: 300,
  /** The API failed or answered in part, so ask again soon. */
  failed: 60,
  /** Converted bytes for one subtitle id cannot change. */
  bytes: 31536000,
} as const;

/** Stremio only ever asks this addon for these, and the manifest only offers these. */
const TYPES = new Set(['movie', 'series']);

/** Where this addon answers, origin and path, with no trailing slash. */
function addonBase(env: Env, url: URL): string {
  return (env.ADDON_BASE || url.origin).replace(/\/+$/, '');
}

/**
 * The request path with the mount point taken off, or null if it falls outside it.
 *
 * The addon is mounted under a path on the host that serves the read API, so every
 * route below matches on what follows the prefix. Returning null rather than falling
 * through is the point: a request that reaches this server from outside the prefix
 * means the tunnel's path rule is wrong, and answering it would shadow the API.
 */
function unprefix(base: string, pathname: string): string | null {
  const prefix = new URL(base).pathname.replace(/\/+$/, '');
  const path = pathname.replace(/\/+$/, '') || '/';
  if (!prefix) return path;
  if (path === prefix) return '/';
  return path.startsWith(`${prefix}/`) ? path.slice(prefix.length) : null;
}

/**
 * Nothing to offer, said the way the protocol wants to hear it.
 *
 * Stremio re-asks on every play, so an empty answer still carries the cache
 * directives; without them the titles we hold nothing for are the ones asked about
 * most often.
 */
function empty(age: number = CACHE.empty): Response {
  return json({ subtitles: [], cacheMaxAge: age, staleRevalidate: age, staleError: 86400 }, age);
}

/**
 * The answer when the API failed, timed out or is limiting this addon: an empty list
 * for a minute. Logged, so an outage does not pass for a run of titles with nothing.
 */
function unavailable(err: unknown): Response {
  console.warn(`lookup failed: ${err instanceof Error ? err.message : String(err)}`);
  return empty(CACHE.failed);
}

/**
 * The subtitles route.
 *
 * Answers with an empty list rather than an error for every "we do not have this":
 * an unknown id, an id from another addon's space, a title with nothing in the
 * viewer's languages, and an API that cannot answer right now. Stremio shows an addon
 * that errors as broken, and none of these are broken.
 */
async function subtitles(
  env: Env,
  url: URL,
  configSegment: string | null,
  type: string,
  rawId: string,
  extraSegment: string | undefined,
  deps: Deps,
): Promise<Response> {
  const config = decodeConfig(configSegment);
  const id = TYPES.has(type) ? parseContentId(rawId) : null;
  if (!id) return empty();

  const extra = parseExtra(extraSegment, url.searchParams);
  const args = { imdb: id.imdb, season: id.season, episode: id.episode, limit: config.limit };
  const api = {
    base: env.API_BASE,
    key: env.SDB_API_KEY,
    fetch: deps.fetch,
    timeoutMs: deps.timeoutMs,
  };

  let result: LookupResult | null;
  try {
    result = await lookupAll({ ...args, languages: config.languages }, api);
  } catch (err) {
    return unavailable(err);
  }
  if (!result) return empty();
  let partial = result.partial === true;

  const pick = (rows: BundleSubtitle[], languages = config.languages) =>
    capPerLanguage(
      order(dropStyled(dropExcluded(rows, config.hearingImpaired), config.styled), {
        languages,
        hearingImpaired: config.hearingImpaired,
        filename: extra.filename,
        season: id.season,
        episode: id.episode,
      }),
      config.perLanguage,
    );

  // The API ignores lang on a whole series or season bundle, so filtering locally is
  // only correct where it actually ran. Filtering on a filter that never ran turns a
  // full list into an empty one.
  let ranked = pick(
    result.filtered
      ? bundleItems(result.bundle)
      : filterLanguages(bundleItems(result.bundle), config.languages),
  );

  // Nothing in the chosen languages, and the viewer would rather have any language
  // than none: the title's most subtitled ones, most first. An unfiltered bundle
  // already holds every language, so only a filtered lookup costs more requests. A
  // partial answer does not show the chosen languages have nothing, so it never
  // falls back.
  if (ranked.length === 0 && !partial && config.fallback === 'any' && config.languages.length > 0) {
    const common = mostSubtitled(result.bundle);
    let any: LookupResult | null = result;
    if (result.filtered) {
      try {
        any = await lookupAll({ ...args, languages: common }, api);
      } catch (err) {
        return unavailable(err);
      }
    }
    if (any) {
      ranked = pick(bundleItems(any.bundle), common);
      partial = any.partial === true;
    }
  }

  const base = addonBase(env, url);
  const out: StremioSubtitle[] = ranked.map((s) => ({
    id: `sdb-${s.id}`,
    url: `${base}/s/${fileId(s)}.vtt`,
    lang: toStremioLang(s.language),
    // Everything /get serves is UTF-8 and the converter emits UTF-8, so this is a
    // fact rather than a hope.
    SubEncoding: 'UTF-8',
  }));

  const age = partial ? CACHE.failed : out.length > 0 ? CACHE.lookup : CACHE.empty;
  // Stremio's own cache directives, which the client honours as well as the HTTP
  // layer. Kept in step with the Cache-Control on the same response.
  return json({ subtitles: out, cacheMaxAge: age, staleRevalidate: age, staleError: 86400 }, age);
}

/** Converted bytes for one subtitle. Immutable, so a cache hit never fetches them again. */
async function bytes(env: Env, id: string, deps: Deps): Promise<Response> {
  if (/^0+$/.test(id)) return error(400, 'not a subtitle id');

  let fetched: Awaited<ReturnType<typeof fetchSubtitle>>;
  try {
    fetched = await fetchSubtitle(id, {
      base: env.API_BASE,
      key: env.SDB_API_KEY,
      fetch: deps.fetch,
      timeoutMs: deps.timeoutMs,
    });
  } catch (err) {
    console.warn(err instanceof Error ? err.message : String(err));
    return error(502, 'subtitle could not be fetched');
  }

  let vtt: string;
  try {
    vtt = toVtt(fetched.text, fetched.format);
  } catch (err) {
    // A row that does not parse is a bad row, not a bad request. Saying so beats
    // handing Stremio an empty track it renders as a working subtitle.
    return error(422, err instanceof ConvertError ? err.message : 'conversion failed');
  }

  return new Response(vtt, {
    headers: withCors({
      'content-type': 'text/vtt; charset=utf-8',
      'cache-control': `public, max-age=${CACHE.bytes}, immutable`,
    }),
  });
}

/** What the routes need from the outside world. Injected so the tests need no network. */
export interface Deps {
  fetch?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}

/** The file's code, or its number, in a `/s/:id.vtt` path; null for any other path. */
function bytesId(path: string): string | null {
  return /^\/s\/([A-Za-z0-9_-]{22}|\d{1,10})\.vtt$/.exec(path)?.[1] ?? null;
}

/** Every route but the logo, which server.ts holds. */
export async function route(req: Request, env: Env, deps: Deps = {}): Promise<Response> {
  if (req.method === 'OPTIONS') return preflight();
  if (req.method !== 'GET' && req.method !== 'HEAD') return error(405, 'method not allowed');

  const url = new URL(req.url);
  const base = addonBase(env, url);
  const path = unprefix(base, url.pathname);
  if (path === null) return error(404, 'no such route');

  if (path === '/health') {
    return json({ ok: true, addon: manifest(base).id, api: env.API_BASE }, 60);
  }

  const subtitleId = bytesId(path);
  if (subtitleId !== null) return bytes(env, subtitleId, deps);

  if (/^(?:\/[^/]+)?\/manifest\.json$/.test(path)) {
    return json(manifest(base), CACHE.manifest);
  }

  const configureMatch = /^(?:\/([^/]+))?\/configure$/.exec(path);
  if (configureMatch) {
    return html(configurePage(base, decodeConfig(configureMatch[1] ?? null)), 3600);
  }

  if (path === '/') return Response.redirect(`${base}/configure`, 302);

  const addon = parseAddonPath(path);
  if (addon?.resource === 'subtitles') {
    return subtitles(env, url, addon.config, addon.type, addon.id, addon.extra, deps);
  }

  return error(404, 'no such route');
}
