#!/usr/bin/env bash
# One-time setup on an Ubuntu VPS. Run as root.
# Creates the user janus and installs Docker, Go 1.25, and build tools.
# It does not enable a firewall and it does not stop other projects.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_root

if [[ ! -f /etc/os-release ]] || ! grep -q '^ID=ubuntu' /etc/os-release; then
  die "This script supports Ubuntu only."
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git jq make gcc g++ pkg-config python3 python3-pip python3-venv openssl

if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

if ! id janus >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash janus
fi
usermod -aG docker janus

GO_VERSION="1.25.4"
if ! command -v go >/dev/null 2>&1 || ! go version | grep -q 'go1\.25'; then
  tmp="$(mktemp)"
  curl -fsSL "https://go.dev/dl/go${GO_VERSION}.linux-amd64.tar.gz" -o "$tmp"
  rm -rf /usr/local/go
  tar -C /usr/local -xzf "$tmp"
  rm -f "$tmp"
fi
ln -sfn /usr/local/go/bin/go /usr/local/bin/go
ln -sfn /usr/local/go/bin/gofmt /usr/local/bin/gofmt

install -d -o janus -g janus -m 0755 /opt/janus
if [[ -d /opt/janus/.git ]]; then
  chown -R janus:janus /opt/janus
fi
if [[ -d "$ROOT" && "$ROOT" != "/opt/janus" ]]; then
  echo "Copy this kit to /opt/janus if it is not already there."
fi

echo
echo "Bootstrap finished."
echo "The firewall was not changed. Leave ufw off if other projects use this VPS."
echo "Next, as the janus user:"
echo "  sudo -iu janus"
echo "  cd /opt/janus"
echo "  bash scripts/01-clone-sources.sh"
