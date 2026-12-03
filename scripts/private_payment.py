#!/usr/bin/env python3
"""Copy the private-payment check into the local block-program source.

A second run changes nothing when the source already has the check.
"""
import sys
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
PACKAGE = ROOT / "privacy" / "janusprivacy"
DEST = ROOT / "src" / "go-qrl" / "core" / "vm" / "janusprivacy"
CONTRACTS = ROOT / "src" / "go-qrl" / "core" / "vm" / "contracts.go"
WRAPPER = ROOT / "src" / "go-qrl" / "core" / "vm" / "janus_privacy.go"
POOL = ROOT / "src" / "go-qrl" / "core" / "txpool" / "legacypool" / "legacypool.go"

WRAPPER_TEXT = """package vm

import "github.com/theQRL/go-qrl/core/vm/janusprivacy"

// janusPrivacy checks a hash-based private payment without seeing the note.
// Address 100 is unused by the blocks already on this testnet.
type janusPrivacy struct{}

func (c *janusPrivacy) RequiredGas(input []byte) uint64 {
	return 2_000_000 + uint64(len(input))*16
}

func (c *janusPrivacy) Run(input []byte) ([]byte, error) {
	return janusprivacy.Run(input)
}
"""


def write_if_changed(path: Path, data: bytes) -> bool:
    if path.exists() and path.read_bytes() == data:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return True


def main() -> None:
    if not (ROOT / "src" / "go-qrl" / "core" / "vm").is_dir():
        raise SystemExit("The block-program source is missing. Run scripts/01-clone-sources.sh first.")
    if not PACKAGE.is_dir():
        raise SystemExit("privacy/janusprivacy is missing from this checkout.")
    changed = False
    for src in sorted(PACKAGE.iterdir()):
        if src.suffix not in {".go", ".json"}:
            continue
        changed |= write_if_changed(DEST / src.name, src.read_bytes().replace(b"\r\n", b"\n"))
    changed |= write_if_changed(WRAPPER, WRAPPER_TEXT.replace("\r\n", "\n").encode())
    contracts = CONTRACTS.read_text()
    if "janusPrivacy{}" not in contracts:
        old = "\tcommon.BytesToAddress([]byte{5}): &bigModExp{},\n}"
        new = "\tcommon.BytesToAddress([]byte{5}): &bigModExp{},\n\tcommon.BytesToAddress([]byte{100}): &janusPrivacy{},\n}"
        if old not in contracts:
            raise SystemExit("Could not add the private-payment check to contracts.go.")
        CONTRACTS.write_text(contracts.replace(old, new, 1))
        changed = True
    pool = POOL.read_text()
    old_cap = "\ttxMaxSize = 4 * txSlotSize // 128KB\n"
    new_cap = "\ttxMaxSize = 8 * txSlotSize // 256KB\n"
    if old_cap in pool:
        POOL.write_text(pool.replace(old_cap, new_cap, 1))
        changed = True
    elif "txMaxSize = 8 * txSlotSize" not in pool:
        raise SystemExit("Could not raise the transaction size cap.")
    print("REBUILD=yes" if changed else "REBUILD=no")


if __name__ == "__main__":
    main()
