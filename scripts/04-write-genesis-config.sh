#!/usr/bin/env bash
# Writes config/values.env from the public address and the local secrets.
# Does not print the mnemonic or the password.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"
if [[ ! -f "$ROOT/.env" ]]; then
  die "Missing .env. Run scripts/01-clone-sources.sh or copy .env.example to .env"
fi
# shellcheck disable=SC1091
source "$ROOT/.env"

address="$(tr -d '[:space:]' < "$ROOT/secrets/deployer.address")"
mnemonic="$(tr -d '\r' < "$ROOT/secrets/mnemonic" | tr '\n' ' ' | sed 's/  */ /g; s/ *$//')"
password="$(tr -d '\r\n' < "$ROOT/secrets/keystore.password")"

if [[ "$address" =~ ^JAN[0-9A-Fa-f]{40}$ || "$address" =~ ^KAL[0-9A-Fa-f]{40}$ ]]; then
  # The stock genesis image still expects the old one-letter label.
  generator_address="Q${address:3}"
elif [[ "$address" =~ ^Q[0-9A-Fa-f]{40}$ ]]; then
  generator_address="$address"
else
  die "secrets/deployer.address does not look like a JAN address."
fi
if [[ -z "$mnemonic" || -z "$password" ]]; then
  die "Run scripts/02-prepare-secrets.sh first."
fi

install -d -m 0755 "$ROOT/config"
cat > "$ROOT/config/values.env" <<EOF
export PRESET_BASE=mainnet
export CHAIN_ID=${CHAIN_ID}
export SLOT_DURATION_IN_SECONDS=${SLOT_DURATION_IN_SECONDS}
export SLOTS_PER_EPOCH=${SLOTS_PER_EPOCH}
export NUMBER_OF_VALIDATORS=${NUMBER_OF_VALIDATORS}
export GENESIS_DELAY=${GENESIS_DELAY}
export GENESIS_TIMESTAMP=$(date +%s)
export GENESIS_GASLIMIT=${GENESIS_GASLIMIT}
export GENESIS_FORK_VERSION=0x10000038
export LIGHT_KDF_ENABLED=true
export KEYSTORE_PASSWORD='${password}'
export EL_AND_CL_MNEMONIC='${mnemonic}'
export WITHDRAWAL_ADDRESS=${generator_address}
# The genesis tool's own default is 64 bytes. This chain's accounts are 20 bytes.
export DEPOSIT_CONTRACT_ADDRESS=Q4242424242424242424242424242424242424242
export EL_PREMINE_ADDRS='{"${generator_address}": {"balance": "${GENESIS_SUPPLY_QRL}"}}'
export ADDITIONAL_PRELOADED_CONTRACTS='{}'
export EXECUTION_FOLLOW_DISTANCE=1
EOF
chmod 600 "$ROOT/config/values.env"

echo "Wrote config/values.env for chain ${CHAIN_ID}."
echo "Setup account ${address} receives ${GENESIS_SUPPLY_QRL%QRL} JANUS."
echo "The two validators lock 40,000 JANUS each. Together with the setup account, that is the 500,000,000 premine."
echo "Next: bash scripts/05-generate-genesis.sh"
