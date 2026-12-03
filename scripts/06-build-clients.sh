#!/usr/bin/env bash
# Builds the consensus client and the validator client from the pinned qrysm checkout.
# gqrl is already built by scripts/03-create-deployer-address.sh.
# Safe to run again. A finished binary is left in place until the source changes.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

if [[ ! -d "$ROOT/src/qrysm/.git" ]]; then
  die "Run scripts/01-clone-sources.sh first."
fi
if [[ ! -x "$ROOT/src/go-qrl/build/bin/gqrl" ]]; then
  die "gqrl is missing. Run scripts/03-create-deployer-address.sh first."
fi
meta="$ROOT/output/metadata"
if [[ ! -s "$meta/genesis.json" || ! -s "$meta/config.yaml" ]]; then
  die "genesis.json and config.yaml are missing. Run scripts/05-generate-genesis.sh first."
fi
mapfile -t deposits < <(find "$meta/validator_keys" -type f -name '*deposit_data*' | sort)
if [[ ${#deposits[@]} -ne 1 ]]; then
  die "Expected one validator deposit file, found ${#deposits[@]}. Do not run script 05 again. Remove output/metadata, run script 04, then script 05 once."
fi
python3 - "$meta/config.yaml" "${deposits[0]}" <<'PY'
import json, sys
config_path, deposit_path = sys.argv[1], sys.argv[2]
fork = ""
for line in open(config_path, encoding="utf-8"):
    if line.startswith("GENESIS_FORK_VERSION:"):
        fork = line.split(":", 1)[1].strip().strip("'\"")
deposits = json.load(open(deposit_path, encoding="utf-8"))
signed = ""
if deposits:
    signed = str(deposits[0].get("fork_version", "")).strip()
if fork.lower() != "0x10000038" or signed.lower() != "0x10000038":
    raise SystemExit(
        "Error: fork version must be 0x10000038 in config.yaml and in the deposit file. "
        f"config={fork or 'missing'} deposit={signed or 'missing'}. "
        "A mismatch makes every deposit signature fail, so genesis has no validators."
    )
if len(deposits) < 1:
    raise SystemExit("Error: the deposit file has no validators.")
print(f"Fork version {fork} matches the deposit file. {len(deposits)} validator deposits.")
PY

export PATH="/usr/local/go/bin:$PATH"
bash "$ROOT/scripts/03c-address-prefix.sh"
install -d "$ROOT/bin"
cd "$ROOT/src/qrysm"

python3 "$ROOT/scripts/apply_work.py"
python3 "$ROOT/scripts/apply_head_rule.py"

echo "Building beacon-chain, validator, and qrysmctl. This can take a long time and several gigabytes of RAM."
go build -o "$ROOT/bin/beacon-chain" ./cmd/beacon-chain
go build -o "$ROOT/bin/validator" ./cmd/validator
go build -o "$ROOT/bin/qrysmctl" ./cmd/qrysmctl

# shellcheck disable=SC1091
source "$ROOT/.env"
ts="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["timestamp"])' "$meta/genesis.json")"

echo "Writing genesis.ssz with the local client so the beacon state includes the validator deposits."
if [[ -f "$ROOT/config/work-genesis" ]]; then
  python3 "$ROOT/scripts/stamp_work_genesis.py" "$meta"
  ts="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["timestamp"])' "$meta/genesis.json")"
fi
"$ROOT/bin/qrysmctl" testnet generate-genesis \
  --num-validators "$NUMBER_OF_VALIDATORS" \
  --deposit-json-file "${deposits[0]}" \
  --gqrl-genesis-json-in "$meta/genesis.json" \
  --output-ssz "$meta/genesis.ssz.new" \
  --chain-config-file "$meta/config.yaml" \
  --genesis-time "$ts"
mv "$meta/genesis.ssz.new" "$meta/genesis.ssz"

echo "Built:"
echo "  $ROOT/bin/beacon-chain"
echo "  $ROOT/bin/validator"
echo "  $ROOT/bin/qrysmctl"
echo "Next: bash scripts/07-start-node.sh"
echo "Do not delete data/execution or data/beacon after this. A reset already removed them."
