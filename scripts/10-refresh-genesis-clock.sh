#!/usr/bin/env bash
# Moves genesis a few minutes ahead and rebuilds the local chain databases.
# Use this when the node was down past the old genesis time. The beacon then
# waits on slots nobody produced, and the execution client stays on block 0.
# Does not print the phrase, the password, or a seed.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"
bash "$ROOT/scripts/09-stop-node.sh"

gqrl="$ROOT/src/go-qrl/build/bin/gqrl"
qrysmctl="$ROOT/bin/qrysmctl"
meta="$ROOT/output/metadata"
[[ -x "$gqrl" ]] || die "gqrl is missing. Run scripts/03-create-deployer-address.sh first."
[[ -x "$qrysmctl" ]] || die "qrysmctl is missing. Run scripts/06-build-clients.sh first."
[[ -s "$meta/genesis.json" && -s "$meta/config.yaml" ]] || die "Genesis files are incomplete."

# shellcheck disable=SC1091
source "$ROOT/.env"
delay="${GENESIS_DELAY:-180}"
ts="$(( $(date +%s) + delay ))"

python3 - "$meta/genesis.json" "$meta/config.yaml" "$ts" <<'PY'
import json
import sys

genesis_path, config_path, ts = sys.argv[1], sys.argv[2], sys.argv[3]
with open(genesis_path, encoding="utf-8") as handle:
    genesis = json.load(handle)
genesis["timestamp"] = int(ts)
with open(genesis_path, "w", encoding="utf-8") as handle:
    json.dump(genesis, handle, indent=2)
    handle.write("\n")

lines = open(config_path, encoding="utf-8").read().splitlines()
found_time = False
found_follow = False
for index, line in enumerate(lines):
    if line.startswith("MIN_GENESIS_TIME:"):
        lines[index] = f"MIN_GENESIS_TIME: {ts}"
        found_time = True
    elif line.startswith("EXECUTION_FOLLOW_DISTANCE:"):
        lines[index] = "EXECUTION_FOLLOW_DISTANCE: 1"
        found_follow = True
if not found_time:
    raise SystemExit("config.yaml has no MIN_GENESIS_TIME")
if not found_follow:
    raise SystemExit("config.yaml has no EXECUTION_FOLLOW_DISTANCE")
with open(config_path, "w", encoding="utf-8") as handle:
    handle.write("\n".join(lines) + "\n")
PY

mapfile -t deposits < <(find "$meta/validator_keys" -type f -name '*deposit_data*' | sort)
if [[ ${#deposits[@]} -ne 1 ]]; then
  die "Expected one validator deposit file, found ${#deposits[@]}."
fi

echo "Rewriting genesis.ssz for the new clock."
"$qrysmctl" testnet generate-genesis \
  --num-validators "$NUMBER_OF_VALIDATORS" \
  --deposit-json-file "${deposits[0]}" \
  --gqrl-genesis-json-in "$meta/genesis.json" \
  --output-ssz "$meta/genesis.ssz.new" \
  --chain-config-file "$meta/config.yaml" \
  --genesis-time "$ts"
mv "$meta/genesis.ssz.new" "$meta/genesis.ssz"

rm -rf "$ROOT/data/execution" "$ROOT/data/beacon" "$ROOT/data/validator"
"$gqrl" --datadir "$ROOT/data/execution" init "$meta/genesis.json"

echo
echo "Genesis is now ${delay} seconds ahead. Start the node before that time passes."
echo "Next: bash scripts/07-start-node.sh"
echo "After the clock passes, run: bash scripts/08-status.sh"
