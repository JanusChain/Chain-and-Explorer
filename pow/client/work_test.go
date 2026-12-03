package beacon

import (
	"math/big"
	"testing"

	"github.com/theQRL/go-qrl/common"
	"github.com/theQRL/go-qrl/core/types"
)

func TestWorkPrizeFollowsTheClock(t *testing.T) {
	minted := new(big.Int)
	finder, validator := workAmounts(0, minted)
	if finder.Cmp(new(big.Int).Mul(big.NewInt(17), workOne)) != 0 || validator.Cmp(new(big.Int).Mul(big.NewInt(3), workOne)) != 0 {
		t.Fatalf("opening prize = %s + %s", finder, validator)
	}
	finder, validator = workAmounts(workHalvingSlots, minted)
	if finder.Cmp(new(big.Int).Mul(big.NewInt(8), workOne)) != 0 || validator.Cmp(new(big.Int).Mul(big.NewInt(2), workOne)) != 0 {
		t.Fatalf("second era = %s + %s", finder, validator)
	}
	finder, validator = workAmounts(workHalvingSlots*5, minted)
	if finder.Cmp(workOne) != 0 || validator.Sign() != 0 {
		t.Fatalf("last era = %s + %s", finder, validator)
	}
}

func TestWorkCapPaysTheFinderFirst(t *testing.T) {
	minted := new(big.Int).Sub(new(big.Int).Set(workMinedCap), big.NewInt(10))
	finder, validator := workAmounts(0, minted)
	if finder.Cmp(big.NewInt(10)) != 0 || validator.Sign() != 0 {
		t.Fatalf("tail = %s + %s", finder, validator)
	}
	finder, validator = workAmounts(0, workMinedCap)
	if finder.Sign() != 0 || validator.Sign() != 0 {
		t.Fatalf("cap still pays %s + %s", finder, validator)
	}
}

func TestLaterAnswerReplacesTheEmptyBlock(t *testing.T) {
	var addr common.Address
	addr[19] = 0x11
	empty := &types.Header{}
	answered := &types.Header{Extra: encodeWork(1, addr)}
	if !preferWorkHeader(empty, big.NewInt(0), answered, big.NewInt(0)) {
		t.Fatal("a guess with no fee must replace the empty block")
	}
	if preferWorkHeader(answered, big.NewInt(5), empty, big.NewInt(0)) {
		t.Fatal("an empty rebuild must not wipe a stored guess")
	}
	if !preferWorkHeader(nil, nil, answered, big.NewInt(0)) {
		t.Fatal("the first built block is kept")
	}
	richer := &types.Header{}
	if !preferWorkHeader(answered, big.NewInt(1), richer, big.NewInt(2)) {
		t.Fatal("a higher fee still replaces the waiting block")
	}
}

func TestWorkAnswerBindsTheAddress(t *testing.T) {
	parent := common.HexToHash("0x22")
	var addr common.Address
	addr[19] = 0x11
	sum := workHash(workChainID, 4, parent, addr, 7)
	if !workMeets(sum, big.NewInt(1)) {
		t.Fatal("difficulty 1 must accept every hash")
	}
	var other common.Address
	other[19] = 0x12
	moved := workHash(workChainID, 4, parent, other, 7)
	if string(sum) == string(moved) {
		t.Fatal("changing the paid address must change the hash")
	}
	extra := encodeWork(7, addr)
	nonce, got, ok := decodeWork(extra)
	if !ok || nonce != 7 || got != addr {
		t.Fatalf("round trip nonce=%d addr=%s ok=%v", nonce, got.Hex(), ok)
	}
}
