#!/usr/bin/env bash
# Installs the faucet signer. The seed is created under /opt/janus/faucet and is not printed.
# Run this once as root, after the explorer code is in /opt/janus.
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run this once as root." >&2
  exit 1
fi
if [[ ! -f /opt/janus/explorer/faucet/package.json ]]; then
  echo "Pull the chain repo into /opt/janus first." >&2
  exit 1
fi
if ! id janus >/dev/null 2>&1; then
  echo "The janus user is missing. Start the chain setup first." >&2
  exit 1
fi

if ! id faucet >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /opt/janus/faucet --shell /usr/sbin/nologin faucet
fi
install -d -m 0755 -o faucet -g faucet /opt/janus/faucet
install -d -m 0700 -o faucet -g faucet /opt/janus/faucet/secrets /opt/janus/faucet/data

node_major=0
if command -v node >/dev/null 2>&1; then
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
fi
if [[ "$node_major" -lt 20 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

cd /opt/janus/explorer/faucet
npm ci --omit=dev
chown -R janus:janus /opt/janus/explorer
chmod -R a+rX /opt/janus/explorer/faucet

sudo -u faucet env \
  FAUCET_SEED=/opt/janus/faucet/secrets/seed \
  FAUCET_ADDRESS=/opt/janus/faucet/address \
  node /opt/janus/explorer/faucet/create-seed.mjs
chown faucet:faucet /opt/janus/faucet/address /opt/janus/faucet/secrets/seed
chmod 644 /opt/janus/faucet/address
chmod 700 /opt/janus/faucet/secrets
chmod 600 /opt/janus/faucet/secrets/seed

node_bin="$(command -v node)"
sed "s#/usr/bin/node#${node_bin}#" /opt/janus/deploy/janus-faucet.service > /etc/systemd/system/janus-faucet.service
systemctl daemon-reload
systemctl enable --now janus-faucet

echo
echo "Faucet signer is on 127.0.0.1:8790. Do not publish that port."
echo "Public address:"
sed 's/^/  /' /opt/janus/faucet/address
echo "The seed was not printed. Next, as janus: bash scripts/12-fund-faucet.sh"
