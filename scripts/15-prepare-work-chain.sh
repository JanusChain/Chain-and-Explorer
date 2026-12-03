#!/usr/bin/env bash
# Marks this folder as a new hash-answer genesis.
# Chain id stays 36530. Replaces the old chain in this folder when given --replace.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"
replace=0
if [[ "${1:-}" == "--replace" ]]; then
  replace=1
fi

old_chain=0
if [[ -d "$ROOT/data/execution" || -d "$ROOT/data/beacon" || -d "$ROOT/data/validator" || -s "$ROOT/output/metadata/genesis.ssz" ]]; then
  old_chain=1
fi
if [[ "$old_chain" -eq 1 && "$replace" -ne 1 ]]; then
  die "This folder still has the old chain. Replace it with: bash scripts/15-prepare-work-chain.sh --replace"
fi
if [[ "$replace" -eq 1 ]]; then
  bash "$ROOT/scripts/09-stop-node.sh"
  rm -rf "$ROOT/data/execution" "$ROOT/data/beacon" "$ROOT/data/validator" "$ROOT/data/wallet"
  rm -rf "$ROOT/output/metadata"
  echo "Stopped the node and removed the old chain data. Signing keys in secrets/ were kept."
fi

if [[ ! -f "$ROOT/.env" ]]; then
  cp "$ROOT/.env.example" "$ROOT/.env"
fi

python3 - "$ROOT/.env" <<'PY'
import pathlib, sys
path = pathlib.Path(sys.argv[1])
text = path.read_text(encoding="utf-8").replace("\r\n", "\n")
needle = "GENESIS_SUPPLY_QRL="
fork = "GENESIS_FORK_VERSION="
if needle not in text:
    raise SystemExit("Error: .env has no GENESIS_SUPPLY_QRL line.")
lines = []
saw_fork = False
for line in text.splitlines():
    if line.startswith(needle):
        lines.append(needle + "499920000QRL")
    elif line.startswith(fork) or line.startswith("export " + fork):
        lines.append(fork + "0x10000038")
        saw_fork = True
    else:
        lines.append(line)
if not saw_fork:
    raise SystemExit("Error: .env has no GENESIS_FORK_VERSION line.")
path.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
PY

install -d -m 0755 "$ROOT/config"
printf 'janus-work-v1\n' > "$ROOT/config/work-genesis"
chmod 644 "$ROOT/config/work-genesis"

echo "This folder will replace the old chain with a new genesis."
echo "Chain id stays 36530. The public RPC address stays the same."
echo "Block zero holds 499,920,000 JANUS in the setup account."
echo "The two validators still lock 40,000 JANUS each. Together that is the 500,000,000 premine."
echo "The other 500,000,000 can appear only when a hash answer is included."
echo "Old balances do not carry over."
echo "Next, in this same folder:"
echo "  bash scripts/01-clone-sources.sh"
echo "  bash scripts/02-prepare-secrets.sh"
echo "  bash scripts/03-create-deployer-address.sh"
echo "  bash scripts/04-write-genesis-config.sh"
echo "  bash scripts/05-generate-genesis.sh"
echo "  bash scripts/06-build-clients.sh"
echo "  bash scripts/07-start-node.sh"
