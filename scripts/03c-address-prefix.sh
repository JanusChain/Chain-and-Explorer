#!/usr/bin/env bash
# Changes the account label to JAN in the local clients.
# The 20-byte id behind the label is not changed, so addresses do not run out.
# Safe to run again. A second run does not rebuild if the source is already patched.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"
export PATH="/usr/local/go/bin:$PATH"
result="$(python3 "$ROOT/scripts/kal_prefix.py" "$ROOT")"
printf '%s\n' "$result"

if [[ "$result" == *REBUILD=yes* ]]; then
  if [[ ! -d "$ROOT/src/go-qrl" ]]; then
    die "go-qrl source is missing."
  fi
  echo "Rebuilding gqrl so addresses use JAN and the unit name is JANUS."
  make -C "$ROOT/src/go-qrl" gqrl
fi

echo "Next, finish genesis if genesis.ssz is not there yet, then build and start the node."
