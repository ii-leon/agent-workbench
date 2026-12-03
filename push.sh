#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "main" ]; then
  echo "push.sh expects branch main, got: $BRANCH" >&2
  exit 1
fi

git pull --rebase --autostash origin "$BRANCH"

if [ -z "$(git status --porcelain)" ]; then
  echo "No changes to push"
  exit 0
fi

NAME="$(git config user.name 2>/dev/null || true)"
EMAIL="$(git config user.email 2>/dev/null || true)"
[ -n "$NAME" ] || NAME="ii-leon"
[ -n "$EMAIL" ] || EMAIL="ii-leon@users.noreply.github.com"

MSG="${*:-Update $(date -u +%Y-%m-%dT%H:%M:%SZ)}"
git add -A
git -c user.name="$NAME" -c user.email="$EMAIL" commit -m "$MSG"
git push origin "$BRANCH"
