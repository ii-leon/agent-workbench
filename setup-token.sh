#!/usr/bin/env bash
set -euo pipefail

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/agent-workbench"
TOKEN_FILE="$CONFIG_DIR/github-token"

mkdir -p "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR"
umask 077

printf 'GitHub token: ' >&2
read -rs TOKEN
printf '\n' >&2
[ -n "$TOKEN" ] || { echo "Empty token" >&2; exit 1; }

printf '%s\n' "$TOKEN" > "$TOKEN_FILE"
chmod 600 "$TOKEN_FILE"
unset TOKEN

echo "Token saved: $TOKEN_FILE"
