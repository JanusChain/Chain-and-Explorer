#!/usr/bin/env bash
# Shared helpers for the Janus testnet. Safe to source more than once.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

die() {
  echo "Error: $*" >&2
  exit 1
}

require_janus_user() {
  if [[ "$(id -un)" != "janus" ]]; then
    echo "This command runs as the janus user, not as root."
    echo "  sudo -iu janus"
    echo "  cd /opt/janus"
    exit 1
  fi
}

require_root() {
  if [[ "$(id -u)" -ne 0 ]]; then
    die "Run this once as root."
  fi
}

require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    die "Docker is not installed. Run scripts/00-vps-bootstrap.sh as root first."
  fi
  if ! docker info >/dev/null 2>&1; then
    die "Docker is installed, but this user cannot talk to it. Log out and back in after bootstrap."
  fi
}
