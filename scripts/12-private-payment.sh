#!/usr/bin/env bash
# Adds the private-payment check to gqrl and rebuilds that program when needed.
# Chain data and keys are left where they are. This does not stop or start the node.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"
export PATH="/usr/local/go/bin:$PATH"
result="$(python3 "$ROOT/scripts/private_payment.py" "$ROOT")"
printf '%s\n' "$result"

binary="$ROOT/src/go-qrl/build/bin/gqrl"
if [[ "$result" == *REBUILD=yes* ]]; then
  if [[ -x "$binary" ]]; then
    cp -a "$binary" "${binary}.previous"
    echo "Saved the current gqrl as ${binary}.previous"
  fi
  echo "Rebuilding gqrl so it can check a private payment."
  make -C "$ROOT/src/go-qrl" gqrl
fi

pidfile="$ROOT/run/execution.pid"
if [[ -f "$pidfile" ]] && kill -0 "$(cat "$pidfile")" 2>/dev/null; then
  echo "The running block program is still the previous one."
  echo "Stop with scripts/09-stop-node.sh, then start with scripts/07-start-node.sh."
fi
