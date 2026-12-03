FROM node:22-bookworm

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    cargo \
    cmake \
    composer \
    curl \
    ffmpeg \
    git \
    golang-go \
    imagemagick \
    jq \
    liblua5.4-dev \
    libsqlite3-dev \
    lua5.4 \
    openjdk-17-jdk-headless \
    perl \
    php-cli \
    pkg-config \
    python3 \
    python3-dev \
    python3-pip \
    python3-venv \
    ruby \
    ruby-dev \
    rustc \
    sqlite3 \
    unzip \
    zip \
  && python3 -m pip install --no-cache-dir --break-system-packages pytest \
  && npm install -g --no-fund --no-audit pnpm yarn typescript tsx \
  && mkdir -p /workspace \
  && chown 1000:1000 /workspace \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace
USER 1000:1000
