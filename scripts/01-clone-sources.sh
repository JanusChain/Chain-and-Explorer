#!/usr/bin/env bash
# Clones the pinned sources listed in VERSIONS.
# Safe to run again. It checks out the same tags or commits.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

# shellcheck disable=SC1091
source "$ROOT/VERSIONS"

install -d "$ROOT/src"

clone_pin() {
  local url="$1" dir="$2" ref="$3"
  if [[ ! -d "$dir/.git" ]]; then
    git clone "$url" "$dir"
  fi
  git -C "$dir" fetch --tags origin
  git -C "$dir" checkout --detach "$ref"
  echo "Pinned $(basename "$dir") at $(git -C "$dir" rev-parse HEAD)"
}

clone_pin "$GO_QRL_URL" "$ROOT/src/go-qrl" "$GO_QRL_REF"
clone_pin "$QRYSM_URL" "$ROOT/src/qrysm" "$QRYSM_REF"
clone_pin "$GO_QRLLIB_URL" "$ROOT/src/go-qrllib" "$GO_QRLLIB_REF"
clone_pin "$GENESIS_URL" "$ROOT/src/qrl-genesis-generator" "$GENESIS_REF"

if [[ ! -f "$ROOT/.env" ]]; then
  cp "$ROOT/.env.example" "$ROOT/.env"
  echo "Created .env from .env.example"
fi

echo
echo "Sources are in /opt/janus/src."
echo "Next: bash scripts/02-prepare-secrets.sh"
