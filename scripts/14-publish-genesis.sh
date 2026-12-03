#!/usr/bin/env bash
# Copies the public genesis and bootnode files where the explorer can serve them.
# Does not copy keys, the faucet seed, or the engine secret.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_root

src="/opt/janus/output/public"
dest="/opt/janus/explorer/static/public"
[[ -s "$src/genesis.json" && -s "$src/genesis.ssz" && -s "$src/config.yaml" ]] || die "Run scripts/11-open-peering.sh as janus first."

install -d -m 0755 -o explorer -g explorer "$dest"
cp "$src/genesis.json" "$src/genesis.ssz" "$src/config.yaml" "$dest/"
if [[ -s "$src/bootnode.txt" ]]; then
  cp "$src/bootnode.txt" "$dest/"
fi
chown explorer:explorer "$dest" "$dest"/*
chmod 644 "$dest"/*
echo "Published genesis files for the explorer. Keys were not copied."
