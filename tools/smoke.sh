#!/usr/bin/env bash
# Asks a running addon for one of everything. smoke.sh <base URL>
set -euo pipefail
base=${1%/}
for _ in $(seq 40); do curl -fs -o /dev/null "$base/health" && break; sleep 0.25; done
body=$(mktemp); head=$(mktemp)
ask() { # <expected status> <content type prefix> <curl arguments...>
  local want=$1 type=$2 got; shift 2
  got=$(curl -sS --max-time 30 -D "$head" -o "$body" -w '%{http_code} %{content_type}' "$@")
  echo "$got ${*: -1}"
  [[ $got == "$want $type"* ]] || { echo "wanted $want $type"; exit 1; }
}
ask 200 application/json "$base/health"
ask 200 application/json "$base/manifest.json"
grep -q '"org.thesubtitledb.stremio"' "$body"
grep -qi '^access-control-allow-origin: \*' "$head"
ask 200 application/json --head "$base/manifest.json"
ask 204 '' -X OPTIONS "$base/manifest.json"
ask 200 image/png "$base/logo.png"
cmp -s "$body" public/logo.png
ask 200 text/html "$base/configure"
ask 302 '' "$base"
ask 404 application/json "$base/nope"
ask 404 application/json "${base%/stremio}/other"
ask 200 application/json "$base/subtitles/movie/tt0133093.json"
vtt=$(grep -o '"url":"[^"]*"' "$body" | sed -n '1s/.*\/s\/\([A-Za-z0-9_-]*\.vtt\)"/\1/p')
[ -n "$vtt" ] || { echo 'no subtitles for a film that has them'; exit 1; }
ask 200 text/vtt "$base/s/$vtt"
head -c 6 "$body" | grep -q WEBVTT
echo ok
