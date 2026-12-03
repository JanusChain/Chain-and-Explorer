#!/usr/bin/env python3
"""Copy the hash-answer rules into the execution client and hook them in.

Safe to run again. The rules stay off unless the genesis extra data is the
work tag, so an older chain built with the same client does not mint.
"""

import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
CLIENT = ROOT / "src" / "go-qrl"
SOURCE = ROOT / "pow" / "client"


def die(message: str) -> None:
    raise SystemExit(f"Error: {message}")


def read(path: pathlib.Path) -> str:
    return path.read_text(encoding="utf-8").replace("\r\n", "\n")


def write(path: pathlib.Path, text: str) -> None:
    path.write_text(text, encoding="utf-8", newline="\n")


def replace_all(text: str, pairs: list[tuple[str, str]], name: str) -> str:
    for old, new in pairs:
        if old not in text:
            die(f"Could not find a hook in {name}. The pinned client changed.")
        text = text.replace(old, new, 1)
    return text


def main() -> None:
    consensus = CLIENT / "consensus" / "beacon" / "consensus.go"
    payload = CLIENT / "miner" / "payload_building.go"
    if not consensus.is_file() or not payload.is_file():
        die("The execution client source is missing. Run scripts/01-clone-sources.sh first.")
    for name in ("work.go", "work_test.go"):
        shutil.copyfile(SOURCE / name, CLIENT / "consensus" / "beacon" / name)

    text = read(consensus)
    if "janus-work" not in text:
        text = replace_all(
            text,
            [
                (
                    """\tif len(header.Extra) > 32 {
\t\treturn fmt.Errorf("extra-data longer than 32 bytes (%d)", len(header.Extra))
\t}""",
                    """\tif len(header.Extra) > 32 {
\t\treturn fmt.Errorf("extra-data longer than 32 bytes (%d)", len(header.Extra))
\t}
\t// janus-work: a hash answer is optional. An empty extra mints nothing.
\tif err := checkWorkHeader(chain, header); err != nil {
\t\treturn err
\t}""",
                ),
                (
                    """\t// Finalize and assemble the block.
\tbeacon.Finalize(chain, header, state, body)""",
                    """\t// janus-work: include one answer, if a miner has sent one for this slot.
\tattachWork(chain, header)
\tbeacon.Finalize(chain, header, state, body)""",
                ),
                (
                    """\t\tstate.AddBalance(w.Address, amount)
\t}
\t// No block reward which is issued by consensus layer instead.
}""",
                    """\t\tstate.AddBalance(w.Address, amount)
\t}
\tapplyWork(chain, header, state) // janus-work
}""",
                ),
                (
                    """func (beacon *Beacon) APIs(chain consensus.ChainHeaderReader) []rpc.API {
\treturn []rpc.API{}
}""",
                    """func (beacon *Beacon) APIs(chain consensus.ChainHeaderReader) []rpc.API {
\t// janus-work
\treturn []rpc.API{{
\t\tNamespace: "qrl",
\t\tService:   &workAPI{chain: chain},
\t}}
}""",
                ),
            ],
            consensus.name,
        )
        write(consensus, text)
        print("Hooked the hash answer into the execution client.")
    else:
        print("The execution client already has the hash-answer hooks.")

    payload_text = read(payload)
    if "janus-work" not in payload_text:
        payload_text = replace_all(
            payload_text,
            [
                (
                    '\t"github.com/theQRL/go-qrl/beacon/engine"\n',
                    '\t"github.com/theQRL/go-qrl/beacon/engine"\n\tjanusbeacon "github.com/theQRL/go-qrl/consensus/beacon"\n',
                ),
                (
                    """\t\t\tcase <-timer.C:
\t\t\t\tstart := time.Now()
\t\t\t\tr := miner.generateWork(fullParams)""",
                    """\t\t\tcase <-janusbeacon.WorkReady(): // janus-work
\t\t\t\tif !timer.Stop() {
\t\t\t\t\tselect {
\t\t\t\t\tcase <-timer.C:
\t\t\t\t\tdefault:
\t\t\t\t\t}
\t\t\t\t}
\t\t\t\ttimer.Reset(200 * time.Millisecond)
\t\t\tcase <-timer.C:
\t\t\t\tstart := time.Now()
\t\t\t\tr := miner.generateWork(fullParams)""",
                ),
            ],
            payload.name,
        )
        write(payload, payload_text)
        print("The block builder rebuilds when an answer arrives.")
    else:
        print("The block builder already waits for hash answers.")

    payload_text = read(payload)
    if "janus-work-keep" not in payload_text:
        old = (
            "\tif payload.full == nil || r.fees.Cmp(payload.fullFees) > 0 {\n"
            "\t\tpayload.full = r.block\n"
            "\t\tpayload.fullFees = r.fees"
        )
        new = (
            "\t// janus-work-keep: a later hash answer has no transaction fee,\n"
            "\t// so it must still replace the block built before the guess arrived.\n"
            "\tif janusbeacon.PreferWorkBlock(payload.full, payload.fullFees, r.block, r.fees) {\n"
            "\t\tpayload.full = r.block\n"
            "\t\tpayload.fullFees = r.fees"
        )
        if old not in payload_text:
            die("Could not find the payload fee check. The pinned client changed.")
        write(payload, payload_text.replace(old, new, 1))
        print("A later hash answer now replaces the block that missed it.")
    else:
        print("The block builder already keeps a later hash answer.")
    patch_burn_floor()


def patch_burn_floor() -> None:
    path = CLIENT / "core" / "state_transition.go"
    text = read(path)
    if "janus-supply-floor" in text:
        print("The base-fee burn already stops at 500,000,000 JANUS.")
        return
    old = """\t\tfee := new(big.Int).SetUint64(st.gasUsed())
\t\tfee.Mul(fee, effectiveTip)
\t\tst.state.AddBalance(st.qrvm.Context.Coinbase, fee)"""
    new = """\t\t// janus-supply-floor: stop burning once supply is 500,000,000 JANUS.
\t\tjanusPayFee(st.state, st.msg.From, st.qrvm.Context.Coinbase, st.gasUsed(), st.qrvm.Context.BaseFee, effectiveTip)"""
    if old not in text:
        die("Could not find the fee payment. The pinned client changed.")
    text = text.replace(old, new, 1)
    helper = """
// janus-supply-floor stops the base-fee burn at 500,000,000 JANUS.
// Coins above that can be burned. The rest of a base fee goes back to the sender.
func janusPayFee(statedb vm.StateDB, sender, coinbase common.Address, gasUsed uint64, baseFee, tip *big.Int) {
	if statedb == nil {
		return
	}
	if baseFee == nil {
		baseFee = new(big.Int)
	}
	if tip == nil || tip.Sign() < 0 {
		tip = new(big.Int)
	}
	burn := new(big.Int).Mul(new(big.Int).SetUint64(gasUsed), baseFee)
	one := new(big.Int).Exp(big.NewInt(10), big.NewInt(18), nil)
	floor := new(big.Int).Mul(big.NewInt(500_000_000), one)
	minted := statedb.GetState(common.BytesToAddress([]byte{0x15}), common.Hash{}).Big()
	burnedAt := common.BytesToAddress([]byte{0x16})
	already := statedb.GetState(burnedAt, common.Hash{}).Big()
	supply := new(big.Int).Add(floor, minted)
	supply.Sub(supply, already)
	room := new(big.Int).Sub(supply, floor)
	if room.Sign() < 0 {
		room = new(big.Int)
	}
	actual := new(big.Int).Set(burn)
	if actual.Cmp(room) > 0 {
		actual = room
	}
	if actual.Sign() > 0 {
		statedb.SetState(burnedAt, common.Hash{}, common.BigToHash(new(big.Int).Add(already, actual)))
	}
	tipPay := new(big.Int).Mul(new(big.Int).SetUint64(gasUsed), tip)
	if tipPay.Sign() > 0 {
		statedb.AddBalance(coinbase, tipPay)
	}
	returned := new(big.Int).Sub(burn, actual)
	if returned.Sign() > 0 {
		statedb.AddBalance(sender, returned)
	}
}
"""
    if not text.endswith("\n"):
        text += "\n"
    write(path, text + helper)
    print("The base-fee burn now stops at 500,000,000 JANUS.")


if __name__ == "__main__":
    sys.exit(main() or 0)
