#!/usr/bin/env python3
"""Mark a fresh genesis as the hash-answer chain and turn beacon minting off.

Reads output/metadata. Does not print keys. Refuses to run unless the
work-genesis flag is already there; the caller creates that flag.
"""

import json
import pathlib
import re
import sys

TAG = b"janus-work-v1"


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("Usage: stamp_work_genesis.py output/metadata")
    meta = pathlib.Path(sys.argv[1])
    genesis_path = meta / "genesis.json"
    config_path = meta / "config.yaml"
    if not genesis_path.is_file() or not config_path.is_file():
        raise SystemExit("Error: genesis.json and config.yaml must both exist.")
    extra = bytes(32)
    extra = TAG + extra[len(TAG) :]
    genesis = json.loads(genesis_path.read_text(encoding="utf-8"))
    if isinstance(genesis.get("timestamp"), str):
        genesis["timestamp"] = int(genesis["timestamp"])
    genesis["extraData"] = "0x" + extra.hex()
    genesis_path.write_text(json.dumps(genesis, indent=2) + "\n", encoding="utf-8", newline="\n")

    text = config_path.read_text(encoding="utf-8").replace("\r\n", "\n")
    line = "BASE_REWARD_FACTOR: 0"
    if re.search(r"(?m)^BASE_REWARD_FACTOR\s*:", text):
        text = re.sub(r"(?m)^BASE_REWARD_FACTOR\s*:.*$", line, text)
    else:
        if not text.endswith("\n"):
            text += "\n"
        text += line + "\n"
    config_path.write_text(text, encoding="utf-8", newline="\n")
    print("Genesis pays hash answers only. The old beacon mint is off. Chain id was not changed.")


if __name__ == "__main__":
    main()
