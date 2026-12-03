#!/usr/bin/env bash
# Shows whether the three processes are running and what block the execution client reports.
# Does not print keys, the phrase, or the password.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"
for name in execution consensus validator; do
  pidfile="$ROOT/run/${name}.pid"
  if [[ -f "$pidfile" ]] && kill -0 "$(cat "$pidfile")" 2>/dev/null; then
    echo "$name running pid $(cat "$pidfile")"
  else
    echo "$name not running"
    if [[ -f "$ROOT/logs/${name}.log" ]]; then
      echo "  last log lines:"
      tail -n 8 "$ROOT/logs/${name}.log" | sed 's/^/  /'
    fi
  fi
done

echo
echo "Execution RPC:"
curl -sS --max-time 5 -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"qrl_blockNumber","params":[]}' \
  http://127.0.0.1:8545 || echo "RPC did not answer."
echo
