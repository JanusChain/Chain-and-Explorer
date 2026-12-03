#!/usr/bin/env bash
# Builds the genesis tool from the pinned sources, then runs it.
# Skips work when output files already exist.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user
require_docker

# shellcheck disable=SC1091
source "$ROOT/VERSIONS"

if [[ ! -s "$ROOT/config/values.env" ]]; then
  die "Run scripts/04-write-genesis-config.sh first."
fi

install -d -m 0755 "$ROOT/output"
meta="$ROOT/output/metadata"
if [[ -s "$meta/genesis.ssz" ]]; then
  echo "Genesis is already written."
  echo "Next: bash scripts/06-build-clients.sh"
  exit 0
fi
if [[ -e "$meta/genesis.json" || -d "$meta/validator_keys" ]]; then
  die "output/metadata is from an unfinished run. Remove it and run this script again: rm -rf output"
fi
gen="$ROOT/src/qrl-genesis-generator"
if [[ ! -f "$gen/Dockerfile" ]]; then
  die "Run scripts/01-clone-sources.sh first."
fi
# The pinned generator writes 64-byte accounts. This chain's node still uses 20-byte accounts.
cp "$ROOT/scripts/genesis_gqrl_20byte.py" "$gen/apps/el-gen/genesis_gqrl.py"
# A raw commit is not always available through a shallow fetch.
sed -i 's|git -C /qrysm fetch --depth 1 origin|git -C /qrysm fetch origin|' "$gen/Dockerfile"

export JANUS_UID="$(id -u)"
export JANUS_GID="$(id -g)"
export QRYSM_GIT_REPO="$QRYSM_URL"
export QRYSM_GIT_REF="$QRYSM_REF"

cd "$ROOT"
echo "Building the genesis tool from the pinned sources. The first build is slow."
docker compose --profile genesis build genesis
echo "The genesis tool prints its inputs, including the phrase and the password."
echo "Leave that output on this screen. Do not copy it into a chat."
docker compose --profile genesis run --rm genesis

echo
echo "Genesis files, if the tool succeeded, are under output/metadata."
echo "This does not start the chain. Starting a node is the next phase."
echo "Record the image you used:"
echo "  docker image inspect janus-genesis:pinned --format '{{.Id}}'"
