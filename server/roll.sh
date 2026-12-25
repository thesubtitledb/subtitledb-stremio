#!/usr/bin/env bash
# Runs what the deployment's branch holds: builds the image from the public repository when
# the branch has moved, then replaces the two containers one at a time. Run in the
# deployment's directory, by stremio-roll@.timer every minute.
#
# When the build or the new container fails, the old image is put back, the other container
# has kept answering, and this exits 1 so the unit is failed.
set -euo pipefail
repo=https://github.com/thesubtitledb/subtitledb-stremio.git
set -a
. ./.env
set +a
[ ! -f tag ] || old=$(cat tag)
sha=$(git ls-remote "$repo" "refs/heads/$BRANCH" | cut -f1)
[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "no branch $BRANCH"; exit 1; }
new=${sha::7}
[ "$new" != "${old:-}" ] || exit 0

docker build --quiet --build-arg GIT_SHA="$sha" --tag "$NAME:$new" "$repo#$sha"
start() { TAG=$1 docker compose up --detach --no-deps --wait --wait-timeout 60 "$2"; }
for c in a b; do
  if ! start "$new" "$c"; then
    docker logs --tail 20 "$NAME-$c" || true
    [ -z "${old:-}" ] || for back in a b; do start "$old" "$back"; done
    exit 1
  fi
done
echo "$new" > tag
echo "$NAME runs $new, was ${old:-nothing}"
# The one before stays, to go back to. Older ones go.
docker images "$NAME" --format '{{.Tag}}' | { grep -vxF -e "$new" -e "${old:-$new}" || true; } |
  while read -r t; do docker rmi "$NAME:$t"; done
