/**
 * Which subtitle Stremio should offer first.
 *
 * Deliberately not the ranking the players and media servers share. Theirs picks one
 * track to attach and has to weigh formats the player may not render; this one orders
 * a menu the viewer reads, every entry of which is already WebVTT by the time it is
 * fetched. What the two do share is release-name similarity, and that function is
 * vendored from upstream rather than rewritten, so a release match means the same
 * thing here as it does in Kodi.
 *
 * Every input except the row itself is optional. Newer Stremio clients drop the extra
 * arguments from the request path, so an order that needs `filename` to work would
 * quietly stop working on them.
 */

import type { HearingImpaired, Styled } from './config.js';
import type { BundleSubtitle, LookupBundle } from './types.js';
import { similarity } from './upstream/similarity.js';

/** Formats the vendored converter can turn into WebVTT. Anything else is not offered. */
export const RENDERABLE = new Set(['srt', 'vtt', 'ass', 'ssa']);

/** How close two release names have to be before it counts as the same encode. */
const SAME_RELEASE = 0.8;

export interface OrderOptions {
  /** Corpus codes, best first. */
  languages: string[];
  hearingImpaired: HearingImpaired;
  /** The playing file's name, when the client sent one. */
  filename?: string | undefined;
  /** From a series id. Used only to drop rows that name a different episode. */
  season?: number | undefined;
  episode?: number | undefined;
}

/**
 * A row that names a season and episode other than the one being watched.
 *
 * A row says nothing about its episode in two different ways: null where the ingest
 * could not parse the numbers, and absent entirely on a drilled episode's rows, which
 * is what the API sends for the request this addon makes on every series play. Both
 * mean "unknown", not "does not match", so both are kept. Treating absent as a
 * mismatch drops every subtitle for every episode, and does it silently.
 */
export function wrongEpisode(s: BundleSubtitle, opts: OrderOptions): boolean {
  if (opts.season === undefined || opts.episode === undefined) return false;
  if (s.season == null || s.episode == null) return false;
  return s.season !== opts.season || s.episode !== opts.episode;
}

function languageRank(s: BundleSubtitle, opts: OrderOptions): number {
  if (opts.languages.length === 0) return 0;
  const i = opts.languages.indexOf(s.language);
  // A language nobody asked for sorts after every language somebody did.
  return i < 0 ? opts.languages.length : i;
}

function hearingRank(s: BundleSubtitle, opts: OrderOptions): number {
  if (opts.hearingImpaired === 'prefer') return s.hearing_impaired ? 0 : 1;
  if (opts.hearingImpaired === 'exclude') return s.hearing_impaired ? 1 : 0;
  return 0;
}

/** 0 when there is no filename to compare against, so it cannot reorder anything. */
function releaseRank(s: BundleSubtitle, opts: OrderOptions): number {
  if (!opts.filename || !s.release_name) return 1;
  return similarity(opts.filename, s.release_name) >= SAME_RELEASE ? 0 : 1;
}

/** A row with under a quarter of its language's median line count is partial. */
const PARTIAL = 4;

/**
 * Rows without the partial ones, which cover only the foreign dialogue. Named like the
 * playing file, one would be the first the viewer is offered. The rule every SubtitleDB
 * plugin applies: a language with fewer than three rows says too little to judge by.
 */
export function dropPartial(rows: BundleSubtitle[]): BundleSubtitle[] {
  const byLanguage = new Map<string, number[]>();
  for (const s of rows) {
    if (!(s.cues > 0)) continue;
    const cues = byLanguage.get(s.language);
    if (cues) cues.push(s.cues);
    else byLanguage.set(s.language, [s.cues]);
  }
  const least = new Map<string, number>();
  for (const [language, cues] of byLanguage) {
    if (cues.length < 3) continue;
    cues.sort((a, b) => a - b);
    least.set(language, (cues[Math.floor(cues.length / 2)] as number) / PARTIAL);
  }
  return rows.filter((s) => !(s.cues > 0 && s.cues < (least.get(s.language) ?? 0)));
}

/**
 * Rows the viewer can actually use, best first.
 *
 * Drops what cannot be converted, what belongs to a different episode and what is
 * partial, then orders
 * on language preference, release match, the hearing-impaired preference, cue count
 * and finally id. The last key is there so the same lookup always produces the same
 * menu: a list that reshuffles between two identical requests looks broken.
 */
export function order(rows: BundleSubtitle[], opts: OrderOptions): BundleSubtitle[] {
  const keep = dropPartial(
    rows.filter((s) => RENDERABLE.has((s.format ?? '').toLowerCase()) && !wrongEpisode(s, opts)),
  );

  return keep.sort((a, b) => {
    const byLang = languageRank(a, opts) - languageRank(b, opts);
    if (byLang !== 0) return byLang;
    const byRelease = releaseRank(a, opts) - releaseRank(b, opts);
    if (byRelease !== 0) return byRelease;
    const byHearing = hearingRank(a, opts) - hearingRank(b, opts);
    if (byHearing !== 0) return byHearing;
    // More cues is a fuller subtitle far more often than it is a padded one.
    if (a.cues !== b.cues) return b.cues - a.cues;
    return a.id - b.id;
  });
}

/** Rows in the languages that were asked for, when the API's own filter did not run. */
export function filterLanguages(rows: BundleSubtitle[], languages: string[]): BundleSubtitle[] {
  if (languages.length === 0) return rows;
  return rows.filter((s) => languages.includes(s.language));
}

/**
 * Rows a viewer who excluded hearing-impaired subtitles should not be offered.
 *
 * Separate from the ordering because 'exclude' means gone, not last, and the ordering
 * has to stay a pure sort so it can be tested as one.
 */
export function dropExcluded(rows: BundleSubtitle[], hi: HearingImpaired): BundleSubtitle[] {
  return hi === 'exclude' ? rows.filter((s) => !s.hearing_impaired) : rows;
}

/**
 * Rows a viewer who left out styled subtitles should not be offered.
 *
 * SubStation Alpha reaches Stremio as plain WebVTT, so its positioned signs and
 * karaoke arrive as ordinary lines. Some viewers would rather not have them at all.
 */
export function dropStyled(rows: BundleSubtitle[], styled: Styled): BundleSubtitle[] {
  if (styled !== 'exclude') return rows;
  return rows.filter((s) => !['ass', 'ssa'].includes((s.format ?? '').toLowerCase()));
}

/**
 * A title's most subtitled languages, most first, for the any-language fallback.
 *
 * Asking the API for no language in particular is not the same thing: it answers in
 * language order, so The Matrix offers 67 Arabic files before any of its 147 English
 * ones. The counts come with every lookup, an empty one included.
 */
export function mostSubtitled(bundle: LookupBundle, n = 3): string[] {
  return Object.entries(bundle.title?.subtitle_languages ?? {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([code]) => code);
}

/**
 * The first n rows of each language, in the order given. 0 keeps every row.
 *
 * Runs on ordered rows, or the n kept would be the first n the API happened to send.
 */
export function capPerLanguage(rows: BundleSubtitle[], n: number): BundleSubtitle[] {
  if (n <= 0) return rows;
  const seen = new Map<string, number>();
  return rows.filter((s) => {
    const k = (seen.get(s.language) ?? 0) + 1;
    seen.set(s.language, k);
    return k <= n;
  });
}
