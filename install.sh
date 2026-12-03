#!/bin/sh
set -eu

REPO_URL="https://github.com/ii-leon/agent-workbench.git"
BRANCH="main"
APP_DIR="${APP_DIR:-/opt/agent-workbench}"
WORKSPACE="${WORKSPACE_ROOT:-/workspace}"
SERVICE="agent-workbench"

log() { printf '\n[agent] %s\n' "$*"; }

if [ "$(id -u)" -ne 0 ]; then
  echo "Run with sudo: curl -fsSL -H "Accept: application/vnd.github.raw+json" https://api.github.com/repos/ii-leon/agent-workbench/contents/install.sh?ref=main | sudo sh" >&2
  exit 1
fi

. /etc/os-release
case "$ID" in
  ubuntu|debian) ;;
  *) echo "Unsupported distro: $ID" >&2; exit 1 ;;
esac

RUN_USER="${SUDO_USER:-root}"
RUN_GROUP="$(id -gn "$RUN_USER")"
export DEBIAN_FRONTEND=noninteractive

log "Installing base packages"
apt-get update -y
FONT_PACKAGES="fonts-noto-core"
if apt-cache show fonts-noto-arabic >/dev/null 2>&1; then
  FONT_PACKAGES="$FONT_PACKAGES fonts-noto-arabic"
fi
apt-get install -y --no-install-recommends ca-certificates curl gnupg git jq xz-utils $FONT_PACKAGES

log "Installing Node.js 22"
install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg
chmod 0644 /etc/apt/keyrings/nodesource.gpg
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main\n' "$(dpkg --print-architecture)" > /etc/apt/sources.list.d/nodesource.list
apt-get update -y
apt-get install -y --no-install-recommends nodejs

log "Installing Docker Engine"
curl -fsSL "https://download.docker.com/linux/${ID}/gpg" | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
chmod 0644 /etc/apt/keyrings/docker.gpg
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/%s %s stable\n' "$(dpkg --print-architecture)" "$ID" "$VERSION_CODENAME" > /etc/apt/sources.list.d/docker.list
apt-get update -y
apt-get install -y --no-install-recommends docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker 2>/dev/null || true

log "Fetching application"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch --all --prune
  git -C "$APP_DIR" reset --hard "origin/$BRANCH"
else
  git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"

log "Installing Node dependencies"
npm ci

log "Installing Chromium for Playwright"
npx playwright install --with-deps chromium

log "Building sandbox image"
docker build -t agent-sandbox:multilang .

log "Building application"
npm run build

log "Preparing clean state"
[ -f .env ] || cp .env.example .env
mkdir -p data "$WORKSPACE"
chown -R "$RUN_USER:$RUN_GROUP" "$APP_DIR"
chown -R 1000:1000 "$WORKSPACE"

log "Installing systemd service"
cat > "/etc/systemd/system/${SERVICE}.service" <<EOF
[Unit]
Description=Agent Workbench
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
if systemctl list-unit-files "${SERVICE}.service" >/dev/null 2>&1; then
  systemctl enable --now "$SERVICE"
  log "Done. Service: systemctl status $SERVICE | App: http://localhost:3001"
else
  log "systemd unavailable. Start manually: cd $APP_DIR && npm start"
fi
