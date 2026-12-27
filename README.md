# TheSubtitleDB for Stremio

Subtitles from [TheSubtitleDB](https://thesubtitledb.org) for films and series in
Stremio. It needs no key or account.

## Install

Paste this into Stremio's Add addon box:

```text
https://api.thesubtitledb.org/integrations/stremio/manifest.json
```

Or choose your settings first on the
[configure page](https://api.thesubtitledb.org/integrations/stremio/configure), which
the addon's Configure button in Stremio also opens.

## Settings

| Setting                   | Default | Options                                          |
| ------------------------- | ------- | ------------------------------------------------ |
| Languages                 | English | Up to 16, best first. None means every language. |
| Hearing impaired          | Include | Include, prefer or exclude                       |
| Subtitles per title       | 50      | 1 to 100, shared across the languages            |
| Subtitles per language    | All     | All, 1, 2, 3 or 5                                |
| Styled subtitles          | Include | Include or leave out .ass and .ssa               |
| If none in your languages | Nothing | Nothing, or any language                         |

## How it works

Stremio asks for subtitles by IMDb id, for a film (`tt0133093`) or an episode
(`tt0944947:1:1`). The addon sorts them by your language order, then by how closely the
release matches the playing file when Stremio sends its name, then by your hearing
impaired choice and the number of lines. It drops any that name a different episode, and
any with under a quarter of the usual line count for its language, which cover only the
foreign dialogue.
Every subtitle is served as WebVTT, converted from SubRip, ASS or SSA when needed.

If the API fails or is busy, the addon answers with an empty list for a minute instead
of an error, so Stremio keeps playing and asks again.

| Path                                          | Answers                                                               |
| --------------------------------------------- | --------------------------------------------------------------------- |
| `/manifest.json`, `/<settings>/manifest.json` | the addon manifest                                                    |
| `/configure`, `/<settings>/configure`         | the settings page                                                     |
| `/subtitles/<type>/<id>.json`                 | the subtitle list                                                     |
| `/s/<id>.vtt`                                 | one subtitle as WebVTT, by the code (or number) in its `download_url` |
| `/health`                                     | a status check                                                        |

## Development

```bash
npm ci
npm test               # unit tests, no network
npm run test:live      # against the real API
npm run typecheck
npm run lint           # lint:fix writes the fixes
npm run check:upstream # code shared with subtitledb-integrations still matches
npm start              # the server on port 8080, needs Bun
```

[docs/testing.md](docs/testing.md) lists what each suite covers.

## Deployment

One Bun container beside the API (`Dockerfile`, `server/compose.yml`). The API's tunnel sends
`/integrations/stremio` on the API's host to it. It asks the API over the private network and
passes the viewer's address on, so the API logs and limits the viewer. Cloudflare keeps the
answers for as long as their `Cache-Control` says, by a cache rule for that path.

| Step        | How                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------- |
| Staging     | runs `main`                                                                                                           |
| Production  | runs the `production` branch. Once CI is green and staging is right: `git push origin <commit>:production`            |
| Way back    | `git push --force origin <older commit>:production`                                                                   |
| On the box  | `server/stremio-roll@.timer` looks every minute, builds the image there and replaces the two containers one at a time |
| First setup | `server/compose.yml`, `server/roll.sh` and a `.env` in `/opt/<name>`, the two units in `/etc/systemd/system`          |
| Check       | `bash tools/smoke.sh https://api.thesubtitledb.org/integrations/stremio`                                              |
