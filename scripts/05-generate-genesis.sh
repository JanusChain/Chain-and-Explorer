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
if [[ -s "$meta/genesis.json" && ! -s "$meta/genesis.ssz" ]]; then
  mapfile -t deposits < <(find "$meta/validator_keys" -type f -name '*deposit_data*' | sort)
  if [[ ${#deposits[@]} -eq 1 ]]; then
    echo "Execution genesis and one deposit file are already written."
    echo "Do not run this image again. A second run would add another deposit file."
    echo "Next: bash scripts/06-build-clients.sh"
    exit 0
  fi
fi
gen="$ROOT/src/qrl-genesis-generator"
if [[ ! -f "$gen/Dockerfile" ]]; then
  die "Run scripts/01-clone-sources.sh first."
fi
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
