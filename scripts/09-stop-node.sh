#!/usr/bin/env bash
# Stops the execution, consensus, and validator processes started by scripts/07-start-node.sh.
# Waits until each process has exited, then releases a leftover beacon database lock.
# Chain data and keys are left on disk.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"

wait_dead() {
  local pid="$1"
  local _i
  for _i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 1
  done
  return 1
}

for name in validator consensus execution; do
  pidfile="$ROOT/run/${name}.pid"
  if [[ -f "$pidfile" ]]; then
    pid="$(cat "$pidfile")"
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" || true
      if wait_dead "$pid"; then
        echo "Stopped $name pid $pid"
      else
        kill -9 "$pid" || true
        wait_dead "$pid" || true
        echo "Forced $name pid $pid to stop"
      fi
    else
      echo "$name was not running."
    fi
    rm -f "$pidfile"
  else
    echo "$name has no pid file."
  fi
done

beacon_db="$ROOT/data/beacon/beaconchaindata/beaconchain.db"
if [[ -f "$beacon_db" ]] && command -v fuser >/dev/null 2>&1 && fuser "$beacon_db" >/dev/null 2>&1; then
  echo "A leftover process still has the beacon database. Asking it to exit."
  fuser -k -TERM "$beacon_db" >/dev/null 2>&1 || true
  sleep 3
  if fuser "$beacon_db" >/dev/null 2>&1; then
    fuser -k -KILL "$beacon_db" >/dev/null 2>&1 || true
    sleep 1
  fi
fi
