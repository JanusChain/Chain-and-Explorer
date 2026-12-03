#!/usr/bin/env bash
# Creates a validator mnemonic and a keystore password on this machine.
# It does not print them. Do not copy them into a chat.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"
install -d -m 0700 "$ROOT/secrets"

if [[ ! -s "$ROOT/secrets/keystore.password" ]]; then
  openssl rand -base64 24 > "$ROOT/secrets/keystore.password"
  chmod 600 "$ROOT/secrets/keystore.password"
  echo "Created secrets/keystore.password"
else
  echo "secrets/keystore.password already exists. Left it alone."
fi

if [[ ! -s "$ROOT/secrets/mnemonic" ]]; then
  if [[ ! -f "$ROOT/src/go-qrllib/qrl/wordlist.go" ]]; then
    die "QRL word list not found. Run scripts/01-clone-sources.sh first."
  fi
  python3 - <<'PY'
import re
import secrets
from pathlib import Path
text = Path("src/go-qrllib/qrl/wordlist.go").read_text()
words = re.findall(r'"([a-z]+)"', text)
if len(words) != 4096:
    raise SystemExit(f"Expected 4096 QRL words, found {len(words)}")
# 32 words is what qrysm's deposit tool generates. Bitcoin-style 24-word phrases are rejected.
picked = [words[i] for i in secrets.SystemRandom().sample(range(4096), 32)]
path = Path("secrets/mnemonic")
path.write_text(" ".join(picked) + "\n")
path.chmod(0o600)
PY
  echo "Created secrets/mnemonic (32 QRL words). It stays in that file."
else
  echo "secrets/mnemonic already exists. Left it alone."
fi

echo
echo "Next, build the execution client and create the deployer address:"
echo "  bash scripts/03-create-deployer-address.sh"
echo "That build can take a long time and needs several gigabytes of RAM."
