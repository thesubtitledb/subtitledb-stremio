/**
 * Requests to the API over the private network, on the viewer's behalf.
 *
 * The addon runs beside the API, so a request does not go out to the internet and back.
 * The rest of the code still names the public hosts, which is what the API builds its own
 * links and redirects from; only the connection goes elsewhere.
 */

/**
 * What Cloudflare says about the viewer. Passed on so the API logs and limits the viewer,
 * not this server. Nothing but the tunnel can reach the server, so nobody can forge them.
 */
const VIEWER = ['cf-connecting-ip', 'cf-ipcountry', 'x-sdb-asn'];

export interface Internal {
  /** Where the API answers on the private network. */
  origin: string;
  /** The public hosts it answers for. A request to any other is refused. */
  hosts: string[];
}

export function internalFetch(
  viewer: Headers,
  { origin, hosts }: Internal,
  doFetch: typeof fetch = fetch,
): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!hosts.includes(url.host)) throw new Error(`${url.host} is not the API`);
    const headers = new Headers(init?.headers);
    headers.set('host', url.host);
    headers.set('x-forwarded-proto', 'https');
    for (const name of VIEWER) {
      const value = viewer.get(name);
      if (value) headers.set(name, value);
    }
    return doFetch(new URL(url.pathname + url.search, origin).toString(), { ...init, headers });
  };
}
