#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/agent-workbench"
TOKEN_FILE="$CONFIG_DIR/github-token"
ASKPASS="$CONFIG_DIR/git-askpass"
REPO_URL="${REPO_URL:-https://github.com/ii-leon/agent-workbench.git}"
BRANCH="main"

mkdir -p "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR"
umask 077

if [ -n "${GITHUB_TOKEN:-}" ]; then
  printf '%s\n' "$GITHUB_TOKEN" > "$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
fi

[ -s "$TOKEN_FILE" ] || { echo "No token. Run ./setup-token.sh first." >&2; exit 1; }

cat > "$ASKPASS" <<'EOF'
#!/bin/sh
case "$1" in
  *Username*) printf '%s\n' x-access-token ;;
  *Password*) cat "$AGENT_GITHUB_TOKEN_FILE" ;;
esac
EOF
chmod 700 "$ASKPASS"
export AGENT_GITHUB_TOKEN_FILE="$TOKEN_FILE"
export GIT_ASKPASS="$ASKPASS"
export GIT_TERMINAL_PROMPT=0
trap 'rm -f "$ASKPASS"' EXIT

if [ ! -d .git ]; then
  git init -b "$BRANCH"
fi

if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "$REPO_URL"
else
  git remote add origin "$REPO_URL"
fi

CURRENT="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || printf '%s' "$BRANCH")"
if [ "$CURRENT" != "$BRANCH" ]; then
  git checkout -B "$BRANCH"
fi

git fetch origin || true

if git show-ref --verify --quiet "refs/remotes/origin/$BRANCH"; then
  git reset --mixed "origin/$BRANCH"
fi

git add -A
if [ -z "$(git status --porcelain)" ]; then
  echo "Already up to date"
  exit 0
fi

NAME="$(git config user.name 2>/dev/null || true)"
EMAIL="$(git config user.email 2>/dev/null || true)"
[ -n "$NAME" ] || NAME="ii-leon"
[ -n "$EMAIL" ] || EMAIL="ii-leon@users.noreply.github.com"

MSG="${*:-Update $(date -u +%Y-%m-%dT%H:%M:%SZ)}"
git -c user.name="$NAME" -c user.email="$EMAIL" commit -m "$MSG"
git push -u origin "$BRANCH"
echo "Pushed $BRANCH to origin"
