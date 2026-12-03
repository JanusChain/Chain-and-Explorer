#!/usr/bin/env python3
"""Let the beacon adopt a later block after the chain was stopped for more than one epoch.

The pinned beacon otherwise keeps the old head forever. The heavier chain still wins.
Safe to run again. Script 01 checks out a clean tree, so script 06 runs this after that.
"""

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
PATH = ROOT / "src" / "qrysm" / "beacon-chain" / "forkchoice" / "doubly-linked-tree" / "node.go"
MARKER = "currentEpoch > justifiedEpoch+1"

OLD = """func (n *Node) viableForHead(justifiedEpoch, currentEpoch primitives.Epoch) bool {
	justified := justifiedEpoch == n.justifiedEpoch || justifiedEpoch == 0
	if !justified && justifiedEpoch+1 == currentEpoch {
		if n.unrealizedJustifiedEpoch+1 >= currentEpoch && n.justifiedEpoch+2 >= currentEpoch {
			justified = true
		}
	}
	return justified
}"""

NEW = """func (n *Node) viableForHead(justifiedEpoch, currentEpoch primitives.Epoch) bool {
	justified := justifiedEpoch == n.justifiedEpoch || justifiedEpoch == n.unrealizedJustifiedEpoch || justifiedEpoch == 0
	if !justified && justifiedEpoch+1 == currentEpoch {
		if n.unrealizedJustifiedEpoch+1 >= currentEpoch && n.justifiedEpoch+2 >= currentEpoch {
			justified = true
		}
	}
	if !justified && currentEpoch > justifiedEpoch+1 {
		justified = true
	}
	return justified
}"""


def main() -> None:
    if not PATH.is_file():
        raise SystemExit("Error: beacon source is missing. Run scripts/01-clone-sources.sh first.")
    text = PATH.read_text(encoding="utf-8").replace("\r\n", "\n")
    if MARKER in text:
        print("The beacon can already move ahead after a long stop.")
        return
    if OLD not in text:
        raise SystemExit("Error: the head rule was not found. The pinned beacon changed. Nothing was written.")
    PATH.write_text(text.replace(OLD, NEW, 1), encoding="utf-8", newline="\n")
    print("The beacon can now move ahead after a stop longer than one epoch.")


if __name__ == "__main__":
    sys.exit(main() or 0)
