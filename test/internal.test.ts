import { describe, expect, it } from 'vitest';
import { fetchSubtitle } from '../src/api.js';
import { internalFetch } from '../src/internal.js';
import { SRT } from './fixtures.js';

const INTERNAL = {
  origin: 'http://api:8080',
  hosts: ['api.example.test', 'files.example.test'],
};

/** Records what was asked, and answers a download the way the API does: a redirect to its files host. */
function recorder() {
  const seen: { url: string; headers: Headers }[] = [];
  const impl = (async (input: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({ url: input, headers });
    return headers.get('host') === 'api.example.test'
      ? new Response(null, {
          status: 302,
          headers: { location: 'https://files.example.test/get/7' },
        })
      : new Response(SRT, { headers: { 'content-type': 'application/x-subrip' } });
  }) as unknown as typeof fetch;
  return { seen, impl };
}

describe('requests over the private network', () => {
  const viewer = new Headers({
    'cf-connecting-ip': '203.0.113.7',
    'cf-ipcountry': 'BR',
    'x-sdb-asn': '64500',
    cookie: 'a=b',
    authorization: 'Bearer theirs',
  });

  it('follows a download through both hosts without leaving it', async () => {
    const { seen, impl } = recorder();
    const got = await fetchSubtitle('7', {
      base: 'https://api.example.test',
      fetch: internalFetch(viewer, INTERNAL, impl),
    });
    expect(got.format).toBe('srt');
    expect(seen.map((s) => s.url)).toEqual([
      'http://api:8080/get/7?client=stremio',
      'http://api:8080/get/7',
    ]);
    expect(seen.map((s) => s.headers.get('host'))).toEqual(INTERNAL.hosts);
  });

  it('names the viewer on every request, and passes nothing else of theirs on', async () => {
    const { seen, impl } = recorder();
    await fetchSubtitle('7', {
      base: 'https://api.example.test',
      fetch: internalFetch(viewer, INTERNAL, impl),
    });
    for (const { headers } of seen) {
      expect(headers.get('cf-connecting-ip')).toBe('203.0.113.7');
      expect(headers.get('cf-ipcountry')).toBe('BR');
      expect(headers.get('x-sdb-asn')).toBe('64500');
      expect(headers.get('user-agent')).toMatch(/^SubtitleDB-Stremio\//);
      expect(headers.has('cookie')).toBe(false);
      expect(headers.has('authorization')).toBe(false);
    }
  });

  it('refuses a host that is not the API', async () => {
    const { seen, impl } = recorder();
    const ask = internalFetch(viewer, INTERNAL, impl);
    await expect(ask('https://elsewhere.example.test/get/7')).rejects.toThrow('is not the API');
    expect(seen).toHaveLength(0);
  });
});
