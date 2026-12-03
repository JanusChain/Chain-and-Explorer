#!/usr/bin/env bash
# Builds gqrl from the pinned go-qrl checkout and creates one ML-DSA account.
# The keystore stays under secrets/deployer. Only the public address is saved.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

if [[ ! -d "$ROOT/src/go-qrl/.git" ]]; then
  die "Run scripts/01-clone-sources.sh first."
fi
if ! command -v go >/dev/null 2>&1; then
  die "Go is missing. Run scripts/00-vps-bootstrap.sh as root."
fi

cd "$ROOT"
export PATH="/usr/local/go/bin:$PATH"
python3 "$ROOT/scripts/apply_work.py"
cd "$ROOT/src/go-qrl"
make gqrl

install -d -m 0700 "$ROOT/secrets/deployer"
address_file="$ROOT/secrets/deployer.address"

if [[ -s "$address_file" ]]; then
  echo "Deployer address already recorded: $(cat "$address_file")"
  echo "Next: bash scripts/04-write-genesis-config.sh"
  exit 0
fi

echo
echo "Creating the deployer account from secrets/keystore.password."
echo "The Hostinger terminal cannot show gqrl's password prompt, so the password stays in that file."
echo "If this command prints a seed or a private key, leave it on this screen. Do not copy it."
echo
cd "$ROOT"
"$ROOT/src/go-qrl/build/bin/gqrl" account new \
  --datadir "$ROOT/secrets/deployer" \
  --password "$ROOT/secrets/keystore.password" \
  --lightkdf \
  | tee "$ROOT/secrets/deployer-account.txt"
chmod 600 "$ROOT/secrets/deployer-account.txt"

python3 - <<'PY'
import re
from pathlib import Path
text = Path("secrets/deployer-account.txt").read_text(errors="replace")
found = re.findall(r"JAN[0-9A-Fa-f]{40}", text) or re.findall(r"KAL[0-9A-Fa-f]{40}", text) or re.findall(r"Q[0-9A-Fa-f]{40}", text)
if not found:
    raise SystemExit("Could not find a public address in the gqrl output. On the VPS, copy only the public address into secrets/deployer.address")
address = max(found, key=len)
Path("secrets/deployer.address").write_text(address + "\n")
Path("secrets/deployer.address").chmod(0o600)
print("Public deployer address saved. Private key material stayed in secrets/deployer.")
PY

echo "Next: bash scripts/04-write-genesis-config.sh"
