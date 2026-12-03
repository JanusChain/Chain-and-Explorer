#!/usr/bin/env bash
# Sends 2,500,000 JANUS from the genesis account to the faucet.
# Refuses to send unless you pass --yes. Does not print the seed or the password.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

if ! command -v node >/dev/null 2>&1; then
  die "Node is missing. Run the faucet install as root first."
fi
if [[ ! -s /opt/janus/explorer/faucet/lib.mjs ]]; then
  die "The faucet code is not in /opt/janus/explorer yet. Pull that repo first."
fi

export JANUS_ROOT="$ROOT"
export JANUS_FAUCET_LIB="/opt/janus/explorer/faucet/lib.mjs"
export JANUS_RPC="http://127.0.0.1:8545"
node "$ROOT/scripts/fund_faucet.mjs" "$@"
