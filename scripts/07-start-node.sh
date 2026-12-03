#!/usr/bin/env bash
# Starts one private node: execution, consensus, and the two genesis validators.
# Published QRL node images do not match this genesis, so this uses the local binaries.
# Safe to run again. Processes that are already running are left alone.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"
bash "$ROOT/scripts/03c-address-prefix.sh"
bash "$ROOT/scripts/12-private-payment.sh"
# shellcheck disable=SC1091
source "$ROOT/.env"

gqrl="$ROOT/src/go-qrl/build/bin/gqrl"
beacon="$ROOT/bin/beacon-chain"
validator="$ROOT/bin/validator"
meta="$ROOT/output/metadata"
exec_dir="$ROOT/data/execution"
beacon_dir="$ROOT/data/beacon"
wallet_dir="$ROOT/data/wallet"
jwt="$ROOT/output/jwt/jwtsecret"
fee_file="$ROOT/secrets/deployer.address"

for bin in "$gqrl" "$beacon" "$validator"; do
  [[ -x "$bin" ]] || die "Missing $bin. Run scripts/06-build-clients.sh first."
done
[[ -s "$meta/genesis.json" && -s "$meta/genesis.ssz" && -s "$meta/config.yaml" ]] || die "Genesis files are incomplete."
[[ -s "$fee_file" ]] || die "Missing secrets/deployer.address."
[[ -s "$meta/keystore_password.txt" ]] || die "Missing output/metadata/keystore_password.txt."

fee="$(tr -d '[:space:]' < "$fee_file")"
install -d -m 0700 "$ROOT/data" "$ROOT/logs" "$ROOT/run" "$ROOT/output/jwt"

if [[ ! -s "$jwt" ]]; then
  echo -n "0x$(openssl rand -hex 32)" > "$jwt"
  chmod 600 "$jwt"
  echo "Created a JWT shared by the execution and consensus clients."
fi

if [[ ! -d "$exec_dir/gqrl" && ! -d "$exec_dir/geth" ]]; then
  "$gqrl" --datadir "$exec_dir" init "$meta/genesis.json"
fi

if [[ ! -d "$wallet_dir/direct" ]]; then
  "$validator" accounts import \
    --accept-terms-of-use \
    --keys-dir "$meta/validator_keys" \
    --wallet-dir "$wallet_dir" \
    --wallet-password-file "$meta/keystore_password.txt" \
    --account-password-file "$meta/keystore_password.txt" \
    || die "Could not import the validator keys."
fi

start_proc() {
  local name="$1"
  shift
  local pidfile="$ROOT/run/${name}.pid"
  if [[ -f "$pidfile" ]] && kill -0 "$(cat "$pidfile")" 2>/dev/null; then
    echo "$name is already running. It kept its old flags."
    return
  fi
  nohup "$@" > "$ROOT/logs/${name}.log" 2>&1 &
  echo $! > "$pidfile"
  echo "Started $name. Log: logs/${name}.log"
}

p2p_file="$ROOT/config/p2p.env"
public_peer=0
if [[ -f "$p2p_file" ]]; then
  # shellcheck disable=SC1090
  source "$p2p_file"
  [[ -n "${P2P_HOST_IP:-}" ]] || die "config/p2p.env is missing P2P_HOST_IP."
  public_peer=1
fi

exec_cmd=(
  "$gqrl"
  --datadir "$exec_dir"
  --networkid "$CHAIN_ID"
  --syncmode full
  --http --http.addr 127.0.0.1 --http.port 8545
  --http.api "qrl,net,web3,engine,debug"
  --authrpc.addr 127.0.0.1 --authrpc.port 8551
  --authrpc.jwtsecret "$jwt"
  --authrpc.vhosts localhost
)
beacon_cmd=(
  "$beacon"
  --accept-terms-of-use
  --datadir "$beacon_dir"
  --genesis-state "$meta/genesis.ssz"
  --chain-config-file "$meta/config.yaml"
  --config-file "$meta/config.yaml"
  --execution-endpoint http://127.0.0.1:8551
  --jwt-secret "$jwt"
  --suggested-fee-recipient "$fee"
  --rpc-host 127.0.0.1 --rpc-port 4000
  --min-sync-peers 0
  --minimum-peers-per-subnet 0
  --contract-deployment-block 0
)
if [[ "$public_peer" -eq 1 ]]; then
  exec_cmd+=(--nat "extip:${P2P_HOST_IP}" --port "${P2P_TCP_PORT:-30303}")
  beacon_cmd+=(--p2p-host-ip "$P2P_HOST_IP")
  if [[ -n "${BEACON_TCP_PORT:-}" ]]; then
    beacon_cmd+=(--p2p-tcp-port "$BEACON_TCP_PORT")
  fi
  if [[ -n "${BEACON_UDP_PORT:-}" ]]; then
    beacon_cmd+=(--p2p-udp-port "$BEACON_UDP_PORT")
  fi
else
  exec_cmd+=(--nodiscover)
  beacon_cmd+=(--p2p-host-ip 127.0.0.1)
fi

start_proc execution "${exec_cmd[@]}"
start_proc consensus "${beacon_cmd[@]}"

sleep 3

start_proc validator \
  "$validator" \
  --accept-terms-of-use \
  --chain-config-file "$meta/config.yaml" \
  --datadir "$ROOT/data/validator" \
  --wallet-dir "$wallet_dir" \
  --wallet-password-file "$meta/keystore_password.txt" \
  --beacon-rpc-provider 127.0.0.1:4000 \
  --suggested-fee-recipient "$fee"

echo
if [[ "$public_peer" -eq 1 ]]; then
  echo "Peer address ${P2P_HOST_IP}. RPC stays on http://127.0.0.1:8545."
  echo "Engine stays on 127.0.0.1:8551. Beacon RPC stays on 127.0.0.1:4000."
  echo "A process that was already running kept its old flags. Stop with scripts/09-stop-node.sh and run this again."
else
  echo "The node is local to this VPS. RPC is http://127.0.0.1:8545"
  echo "It is not open to the internet. scripts/11-open-peering.sh is what advertises peers."
fi
echo "Next: bash scripts/08-status.sh"
