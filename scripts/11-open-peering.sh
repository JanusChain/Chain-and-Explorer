#!/usr/bin/env bash
# Advertises this node to other testnet peers.
# Does not delete chain data, keys, or the genesis.
# RPC, the engine port, and the beacon RPC stay on 127.0.0.1.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_janus_user

cd "$ROOT"
# shellcheck disable=SC1091
source "$ROOT/.env"

host_ip="${1:-179.236.71.209}"
if [[ ! "$host_ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  die "Pass a public IPv4 address, or omit it to use 179.236.71.209."
fi

gqrl="$ROOT/src/go-qrl/build/bin/gqrl"
beacon="$ROOT/bin/beacon-chain"
[[ -x "$gqrl" && -x "$beacon" ]] || die "The node binaries are missing. Start from scripts/07-start-node.sh first."

port_default() {
  local bin="$1"
  local flag="$2"
  "$bin" --help 2>&1 | python3 -c '
import sys
flag = "--" + sys.argv[1]
lines = sys.stdin.read().splitlines()
for index, line in enumerate(lines):
    if flag in line.split():
        window = " ".join(lines[index:index + 2])
        marker = "default:"
        if marker in window:
            tail = window.split(marker, 1)[1].strip()
            number = ""
            for char in tail:
                if char.isdigit():
                    number += char
                elif number:
                    break
            print(number)
            raise SystemExit
print("")
' "$flag" || true
}

exec_port="$(port_default "$gqrl" "port")"
beacon_tcp="$(port_default "$beacon" "p2p-tcp-port")"
beacon_udp="$(port_default "$beacon" "p2p-udp-port")"
if [[ -z "$exec_port" ]]; then
  exec_port=30303
  echo "gqrl --help did not print a default for --port. Using 30303, the client default."
fi

install -d -m 0700 "$ROOT/config"
p2p_file="$ROOT/config/p2p.env"
{
  echo "P2P_HOST_IP=$host_ip"
  echo "P2P_TCP_PORT=$exec_port"
  if [[ -n "$beacon_tcp" ]]; then
    echo "BEACON_TCP_PORT=$beacon_tcp"
  fi
  if [[ -n "$beacon_udp" ]]; then
    echo "BEACON_UDP_PORT=$beacon_udp"
  fi
} > "$p2p_file"
chmod 600 "$p2p_file"

echo
echo "Peer address: $host_ip"
echo "Execution peer port: $exec_port (TCP and UDP)"
if [[ -n "$beacon_tcp" ]]; then
  echo "Beacon TCP port: $beacon_tcp"
else
  echo "beacon-chain --help did not print --p2p-tcp-port. The binary will use its own default."
  echo "Read logs/consensus.log for the listening port before you allow it in a firewall. Do not guess."
fi
if [[ -n "$beacon_udp" ]]; then
  echo "Beacon UDP port: $beacon_udp"
fi
echo
echo "Stopping the node. New blocks pause until it starts again."
echo "Chain data, validator keys, and the genesis stay on disk."
bash "$ROOT/scripts/09-stop-node.sh"
bash "$ROOT/scripts/07-start-node.sh"

echo
echo "Waiting for the execution client to open its local socket."
ipc=""
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  ipc="$(find "$ROOT/data/execution" -name '*.ipc' -type s -print -quit 2>/dev/null || true)"
  if [[ -n "$ipc" ]]; then
    break
  fi
  sleep 2
done

pub="$ROOT/output/public"
install -d -m 0755 "$pub"
cp "$ROOT/output/metadata/genesis.json" "$ROOT/output/metadata/genesis.ssz" "$ROOT/output/metadata/config.yaml" "$pub/"
chmod 644 "$pub/genesis.json" "$pub/genesis.ssz" "$pub/config.yaml"

python3 - "$ipc" "$pub/bootnode.txt" <<'PY'
import json, socket, sys
ipc, dest = sys.argv[1], sys.argv[2]
lines = []
if ipc:
    request = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "admin_nodeInfo", "params": []}).encode()
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        sock.connect(ipc)
        sock.sendall(request)
        sock.shutdown(socket.SHUT_WR)
        chunks = []
        while True:
            piece = sock.recv(65536)
            if not piece:
                break
            chunks.append(piece)
        payload = json.loads(b"".join(chunks).decode())
        enode = payload.get("result", {}).get("enode", "")
        if enode:
            lines.append(enode)
    except OSError as exc:
        lines.append("enode unavailable: " + str(exc))
    finally:
        sock.close()
else:
    lines.append("enode unavailable: execution socket was not found yet.")
open(dest, "w", encoding="utf-8").write("\n".join(lines) + "\n")
PY

if [[ -f "$ROOT/logs/consensus.log" ]]; then
  python3 - "$ROOT/logs/consensus.log" "$pub/bootnode.txt" <<'PY'
import re, sys
log, dest = sys.argv[1], sys.argv[2]
text = open(log, encoding="utf-8", errors="replace").read()
found = re.findall(r"(?:enr:|qnr:|kal:)[A-Za-z0-9_-]+", text)
if not found:
    raise SystemExit
existing = open(dest, encoding="utf-8").read().splitlines()
# The identity string is public. Keep the last one the log printed.
line = found[-1]
if line not in existing:
    existing.append(line)
open(dest, "w", encoding="utf-8").write("\n".join(existing) + "\n")
PY
fi
chmod 644 "$pub/bootnode.txt"

echo
echo "Public files are in output/public. They are genesis and the peer address. No keys."
echo "RPC is still http://127.0.0.1:8545. Engine is still 127.0.0.1:8551. Beacon RPC is still 127.0.0.1:4000."
echo
echo "Do not enable ufw. Do not create a Hostinger firewall if you do not already have one."
echo "If a firewall already exists, allow only these ports:"
echo "  TCP and UDP $exec_port"
if [[ -n "$beacon_tcp" ]]; then
  echo "  TCP $beacon_tcp"
fi
if [[ -n "$beacon_udp" ]]; then
  echo "  UDP $beacon_udp"
fi
echo
echo "As root, publish the genesis files to the explorer:"
echo "  bash /opt/janus/scripts/14-publish-genesis.sh"
echo
echo "Bootnode file:"
sed 's/^/  /' "$pub/bootnode.txt"
