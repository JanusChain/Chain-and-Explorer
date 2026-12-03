#!/usr/bin/env bash
# Runs the pinned genesis image. Skips work when output files already exist.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user
require_docker

if [[ ! -s "$ROOT/config/values.env" ]]; then
  die "Run scripts/04-write-genesis-config.sh first."
fi

install -d -m 0755 "$ROOT/output"
meta="$ROOT/output/metadata"
if [[ -s "$meta/genesis.json" && ! -s "$meta/genesis.ssz" ]]; then
  mapfile -t deposits < <(find "$meta/validator_keys" -type f -name '*deposit_data*' | sort)
  if [[ ${#deposits[@]} -eq 1 ]]; then
    echo "Execution genesis and one deposit file are already written."
    echo "Do not run this image again. A second run would add another deposit file."
    echo "Next: bash scripts/06-build-clients.sh"
    exit 0
  fi
fi
export JANUS_UID="$(id -u)"
export JANUS_GID="$(id -g)"

cd "$ROOT"
echo "The genesis tool prints its inputs, including the phrase and the password."
echo "Leave that output on this screen. Do not copy it into a chat."
docker compose --profile genesis run --rm genesis

echo
echo "Genesis files, if the image succeeded, are under output/metadata."
echo "This does not start the chain. Starting a node is the next phase."
echo "Record the image you used:"
echo "  docker image inspect qrledger/qrysm:qrl-genesis-generator-latest --format '{{.Id}}'"
