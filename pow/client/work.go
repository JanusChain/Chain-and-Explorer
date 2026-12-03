package beacon

import (
	"bytes"
	"encoding/binary"
	"errors"
	"math/big"
	"strings"
	"sync"
	"time"

	"github.com/theQRL/go-qrl/common"
	"github.com/theQRL/go-qrl/common/hexutil"
	"github.com/theQRL/go-qrl/consensus"
	"github.com/theQRL/go-qrl/core/state"
	"github.com/theQRL/go-qrl/core/types"
	"github.com/theQRL/go-qrl/crypto"
)

const (
	workChainID      = 36530
	workSlotSeconds  = 10
	workWindow       = 80
	workHalvingSlots = 12623040 // four years of 10-second slots
	workTag          = "JANUS1"
	workGenesisText  = "janus-work-v1"
)

var (
	workInitialDifficulty = big.NewInt(1 << 18)
	workMinDifficulty     = big.NewInt(256)
	workOne               = new(big.Int).Exp(big.NewInt(10), big.NewInt(18), nil)
	workMinedCap          = new(big.Int).Mul(big.NewInt(500_000_000), workOne)
	workTwo256            = new(big.Int).Lsh(big.NewInt(1), 256)
	workCounterAddr       = common.BytesToAddress([]byte{0x15})
	workPrizes            = [][2]uint64{
		{17, 3},
		{8, 2},
		{4, 1},
		{2, 1},
		{1, 1},
		{1, 0},
	}

	errWorkProof = errors.New("hash answer does not match this block")

	workMu      sync.Mutex
	workPool    = map[workKey]workSolution{}
	workReady   = make(chan struct{}, 1)
	workSerial  uint64
	workDiffMux sync.Mutex
	workDiffs   = map[common.Hash]*big.Int{}
)

type workKey struct {
	parent common.Hash
	time   uint64
}

type workSolution struct {
	nonce uint64
	addr  common.Address
	hash  common.Hash
}

type workAPI struct {
	chain consensus.ChainHeaderReader
}

type workAck struct {
	Accepted bool   `json:"accepted"`
	Number   uint64 `json:"number"`
}

type workReply struct {
	ChainId    string `json:"chainId"`
	ParentHash string `json:"parentHash"`
	Timestamp  string `json:"timestamp"`
	Slot       string `json:"slot"`
	Difficulty string `json:"difficulty"`
	Target     string `json:"target"`
}

// WorkReady wakes the payload builder when a better answer arrives.
func WorkReady() <-chan struct{} { return workReady }

func workGenesisExtra() []byte {
	extra := make([]byte, 32)
	copy(extra, workGenesisText)
	return extra
}

func workEnabled(chain consensus.ChainHeaderReader) bool {
	if chain == nil || chain.Config() == nil || chain.Config().ChainID == nil {
		return false
	}
	if chain.Config().ChainID.Cmp(big.NewInt(workChainID)) != 0 {
		return false
	}
	genesis := chain.GetHeaderByNumber(0)
	if genesis == nil {
		return false
	}
	return string(genesis.Extra) == string(workGenesisExtra())
}

func workSlot(chain consensus.ChainHeaderReader, header *types.Header) (uint64, bool) {
	genesis := chain.GetHeaderByNumber(0)
	if genesis == nil || header == nil || header.Time < genesis.Time {
		return 0, false
	}
	return (header.Time - genesis.Time) / workSlotSeconds, true
}

func workHash(chainID, slot uint64, parent common.Hash, addr common.Address, nonce uint64) []byte {
	buf := make([]byte, 82)
	copy(buf, workTag)
	binary.BigEndian.PutUint64(buf[6:], chainID)
	binary.BigEndian.PutUint64(buf[14:], slot)
	copy(buf[22:], parent[:])
	copy(buf[54:], addr[:])
	binary.BigEndian.PutUint64(buf[74:], nonce)
	return crypto.Keccak256(buf)
}

func workMeets(hash []byte, difficulty *big.Int) bool {
	if difficulty == nil || difficulty.Sign() <= 0 || len(hash) == 0 {
		return false
	}
	value := new(big.Int).SetBytes(hash)
	value.Mul(value, difficulty)
	return value.Cmp(workTwo256) < 0
}

func workTarget(difficulty *big.Int) *big.Int {
	limit := new(big.Int).Sub(workTwo256, big.NewInt(1))
	return limit.Div(limit, difficulty)
}

func encodeWork(nonce uint64, addr common.Address) []byte {
	extra := make([]byte, 32)
	extra[0] = 1
	binary.BigEndian.PutUint64(extra[1:9], nonce)
	copy(extra[9:29], addr[:])
	return extra
}

func decodeWork(extra []byte) (uint64, common.Address, bool) {
	if len(extra) != 32 || extra[0] != 1 || extra[29] != 0 || extra[30] != 0 || extra[31] != 0 {
		return 0, common.Address{}, false
	}
	var addr common.Address
	copy(addr[:], extra[9:29])
	return binary.BigEndian.Uint64(extra[1:9]), addr, true
}

func workAncestor(chain consensus.ChainHeaderReader, header *types.Header, number uint64) *types.Header {
	if header == nil || header.Number == nil {
		return nil
	}
	current := header
	for current != nil && current.Number.Uint64() > number {
		if current.Number.Uint64() == 0 {
			return nil
		}
		current = chain.GetHeader(current.ParentHash, current.Number.Uint64()-1)
	}
	if current != nil && current.Number.Uint64() == number {
		return current
	}
	return nil
}

func workTightness(header *types.Header, difficulty *big.Int, chain consensus.ChainHeaderReader) int64 {
	nonce, addr, ok := decodeWork(header.Extra)
	if !ok {
		return 0
	}
	slot, aligned := workSlot(chain, header)
	if !aligned {
		return 0
	}
	sum := workHash(workChainID, slot, header.ParentHash, addr, nonce)
	if !workMeets(sum, difficulty) {
		return 0
	}
	value := new(big.Int).SetBytes(sum)
	if value.Sign() == 0 {
		return 4
	}
	ratio := workTarget(difficulty)
	ratio.Div(ratio, value)
	if ratio.Cmp(big.NewInt(4)) > 0 {
		return 4
	}
	if ratio.Sign() == 0 {
		return 1
	}
	return ratio.Int64()
}

func workRetarget(chain consensus.ChainHeaderReader, boundary *types.Header, previous *big.Int) *big.Int {
	var total int64
	cursor := boundary
	for i := 0; i < workWindow && cursor != nil; i++ {
		total += workTightness(cursor, previous, chain)
		if cursor.Number.Uint64() == 0 {
			break
		}
		cursor = chain.GetHeader(cursor.ParentHash, cursor.Number.Uint64()-1)
	}
	next := new(big.Int).Set(previous)
	if total == 0 {
		next.Rsh(next, 1)
	} else {
		next.Mul(next, big.NewInt(total))
		next.Div(next, big.NewInt(workWindow))
	}
	half := new(big.Int).Rsh(new(big.Int).Set(previous), 1)
	double := new(big.Int).Lsh(new(big.Int).Set(previous), 1)
	if next.Cmp(half) < 0 {
		next = half
	}
	if next.Cmp(double) > 0 {
		next = double
	}
	if next.Cmp(workMinDifficulty) < 0 {
		next = new(big.Int).Set(workMinDifficulty)
	}
	return next
}

func workDifficulty(chain consensus.ChainHeaderReader, header *types.Header) *big.Int {
	if header == nil || header.Number == nil {
		return new(big.Int).Set(workInitialDifficulty)
	}
	epoch := header.Number.Uint64() / workWindow
	if epoch == 0 {
		return new(big.Int).Set(workInitialDifficulty)
	}
	var pending []*types.Header
	cursor := header
	for e := epoch; e >= 1; e-- {
		boundary := workAncestor(chain, cursor, e*workWindow-1)
		if boundary == nil {
			return new(big.Int).Set(workInitialDifficulty)
		}
		workDiffMux.Lock()
		cached, ok := workDiffs[boundary.Hash()]
		workDiffMux.Unlock()
		pending = append(pending, boundary)
		if ok {
			_ = cached
			break
		}
		cursor = boundary
		if e == 1 {
			break
		}
	}
	difficulty := new(big.Int).Set(workInitialDifficulty)
	for i := len(pending) - 1; i >= 0; i-- {
		boundary := pending[i]
		workDiffMux.Lock()
		cached, ok := workDiffs[boundary.Hash()]
		workDiffMux.Unlock()
		if ok {
			difficulty = new(big.Int).Set(cached)
			continue
		}
		updated := workRetarget(chain, boundary, difficulty)
		workDiffMux.Lock()
		workDiffs[boundary.Hash()] = updated
		workDiffMux.Unlock()
		difficulty = new(big.Int).Set(updated)
	}
	return difficulty
}

func workAmounts(slot uint64, minted *big.Int) (*big.Int, *big.Int) {
	era := slot / workHalvingSlots
	if era >= uint64(len(workPrizes)) {
		era = uint64(len(workPrizes) - 1)
	}
	finder := new(big.Int).Mul(big.NewInt(int64(workPrizes[era][0])), workOne)
	validator := new(big.Int).Mul(big.NewInt(int64(workPrizes[era][1])), workOne)
	room := new(big.Int).Sub(workMinedCap, minted)
	if room.Sign() <= 0 {
		return new(big.Int), new(big.Int)
	}
	if finder.Cmp(room) > 0 {
		finder = room
	}
	left := new(big.Int).Sub(room, finder)
	if validator.Cmp(left) > 0 {
		validator = left
	}
	return finder, validator
}

func checkWorkHeader(chain consensus.ChainHeaderReader, header *types.Header) error {
	if !workEnabled(chain) || len(header.Extra) == 0 {
		return nil
	}
	nonce, addr, ok := decodeWork(header.Extra)
	if !ok || header.Number == nil {
		return errWorkProof
	}
	slot, aligned := workSlot(chain, header)
	if !aligned || (header.Time-chain.GetHeaderByNumber(0).Time)%workSlotSeconds != 0 {
		return errWorkProof
	}
	difficulty := workDifficulty(chain, header)
	sum := workHash(workChainID, slot, header.ParentHash, addr, nonce)
	if !workMeets(sum, difficulty) {
		return errWorkProof
	}
	return nil
}

func attachWork(chain consensus.ChainHeaderReader, header *types.Header) {
	if !workEnabled(chain) {
		return
	}
	header.Extra = nil
	if header.Number == nil {
		return
	}
	slot, aligned := workSlot(chain, header)
	if !aligned {
		return
	}
	difficulty := workDifficulty(chain, header)
	workMu.Lock()
	answer, ok := workPool[workKey{parent: header.ParentHash, time: header.Time}]
	workMu.Unlock()
	if !ok {
		return
	}
	sum := workHash(workChainID, slot, header.ParentHash, answer.addr, answer.nonce)
	if !workMeets(sum, difficulty) {
		return
	}
	header.Extra = encodeWork(answer.nonce, answer.addr)
}

func applyWork(chain consensus.ChainHeaderReader, header *types.Header, statedb *state.StateDB) {
	if !workEnabled(chain) || statedb == nil || len(header.Extra) == 0 {
		return
	}
	if checkWorkHeader(chain, header) != nil {
		return
	}
	nonce, addr, ok := decodeWork(header.Extra)
	if !ok {
		return
	}
	slot, _ := workSlot(chain, header)
	sum := workHash(workChainID, slot, header.ParentHash, addr, nonce)
	paidKey := common.BytesToHash(sum)
	if paidKey == (common.Hash{}) || statedb.GetState(workCounterAddr, paidKey) != (common.Hash{}) {
		return
	}
	minted := statedb.GetState(workCounterAddr, common.Hash{}).Big()
	finder, validator := workAmounts(slot, minted)
	if finder.Sign() > 0 {
		statedb.AddBalance(addr, finder)
	}
	if validator.Sign() > 0 && header.Coinbase != (common.Address{}) {
		statedb.AddBalance(header.Coinbase, validator)
	} else {
		validator = new(big.Int)
	}
	total := new(big.Int).Add(minted, finder)
	total.Add(total, validator)
	statedb.SetState(workCounterAddr, common.Hash{}, common.BigToHash(total))
	statedb.SetState(workCounterAddr, paidKey, common.BytesToHash([]byte{1}))
}

func signalWork() {
	select {
	case workReady <- struct{}{}:
	default:
	}
}

// PreferWorkBlock reports whether a rebuilt block should replace the one
// already waiting. The block is assembled before a guess arrives, and a guess
// adds no transaction fee, so a fee check alone throws the paying block away.
func PreferWorkBlock(previous *types.Block, previousFees *big.Int, next *types.Block, nextFees *big.Int) bool {
	var previousHeader *types.Header
	var nextHeader *types.Header
	if previous != nil {
		previousHeader = previous.Header()
	}
	if next != nil {
		nextHeader = next.Header()
	}
	return preferWorkHeader(previousHeader, previousFees, nextHeader, nextFees)
}

func preferWorkHeader(previous *types.Header, previousFees *big.Int, next *types.Header, nextFees *big.Int) bool {
	if next == nil {
		return false
	}
	if previous == nil {
		return true
	}
	if previousFees == nil {
		previousFees = new(big.Int)
	}
	if nextFees == nil {
		nextFees = new(big.Int)
	}
	if nextFees.Cmp(previousFees) > 0 {
		return true
	}
	_, _, nextOK := decodeWork(next.Extra)
	if !nextOK {
		return false
	}
	_, _, previousOK := decodeWork(previous.Extra)
	if !previousOK || nextFees.Cmp(previousFees) == 0 {
		return true
	}
	return false
}

func parseWorkAddress(input string) (common.Address, error) {
	text := strings.TrimSpace(input)
	if len(text) >= 3 && strings.EqualFold(text[:3], "KAL") {
		text = text[3:]
	}
	if !strings.HasPrefix(text, "0x") && !strings.HasPrefix(text, "0X") {
		text = "0x" + text
	}
	raw, err := hexutil.Decode(text)
	if err != nil || len(raw) != 20 {
		return common.Address{}, errors.New("enter a KAL address")
	}
	return common.BytesToAddress(raw), nil
}

// GetWork tells a miner what to hash. A guess is not a signature.
func (api *workAPI) GetWork() (*workReply, error) {
	if !workEnabled(api.chain) {
		return nil, errors.New("this chain does not pay hash answers")
	}
	head := api.chain.CurrentHeader()
	genesis := api.chain.GetHeaderByNumber(0)
	if head == nil || genesis == nil || head.Number == nil {
		return nil, errors.New("the chain is not ready")
	}
	next := &types.Header{
		ParentHash: head.Hash(),
		Number:     new(big.Int).Add(head.Number, common.Big1),
		Time:       head.Time + workSlotSeconds,
	}
	// The beacon writes the current slot when the head has fallen behind the clock.
	// Miners hash that same timestamp, or the answer cannot be included.
	wall := uint64(time.Now().Unix())
	if wall > genesis.Time {
		wallSlot := (wall - genesis.Time) / workSlotSeconds
		wallTime := genesis.Time + wallSlot*workSlotSeconds
		if wallTime > head.Time {
			next.Time = wallTime
		}
	}
	slot, _ := workSlot(api.chain, next)
	difficulty := workDifficulty(api.chain, next)
	target := workTarget(difficulty)
	raw := make([]byte, 32)
	target.FillBytes(raw)
	return &workReply{
		ChainId:    hexutil.EncodeBig(big.NewInt(workChainID)),
		ParentHash: head.Hash().Hex(),
		Timestamp:  hexutil.EncodeUint64(next.Time),
		Slot:       hexutil.EncodeUint64(slot),
		Difficulty: hexutil.EncodeBig(difficulty),
		Target:     hexutil.Encode(raw),
	}, nil
}

// SubmitWork stores one answer for the puzzle the miner was given.
// It does not spend a key. The parent and timestamp must be the ones from GetWork.
func (api *workAPI) SubmitWork(nonceText string, address string, timestampText string, parentText string) (*workAck, error) {
	if !workEnabled(api.chain) {
		return nil, errors.New("this chain does not pay hash answers")
	}
	head := api.chain.CurrentHeader()
	genesis := api.chain.GetHeaderByNumber(0)
	if head == nil || genesis == nil || head.Number == nil {
		return nil, errors.New("the chain is not ready")
	}
	nonce, err := hexutil.DecodeUint64(nonceText)
	if err != nil {
		return nil, errors.New("the nonce has to be a hex number")
	}
	addr, err := parseWorkAddress(address)
	if err != nil {
		return nil, err
	}
	parent := common.HexToHash(parentText)
	if parent != head.Hash() {
		return nil, errors.New("the ergon moved on")
	}
	timestamp, err := hexutil.DecodeUint64(timestampText)
	if err != nil || timestamp <= head.Time || (timestamp-genesis.Time)%workSlotSeconds != 0 {
		return nil, errors.New("the ergon moved on")
	}
	slot := (timestamp - genesis.Time) / workSlotSeconds
	next := &types.Header{
		ParentHash: parent,
		Number:     new(big.Int).Add(head.Number, common.Big1),
		Time:       timestamp,
	}
	difficulty := workDifficulty(api.chain, next)
	sum := workHash(workChainID, slot, parent, addr, nonce)
	if !workMeets(sum, difficulty) {
		return &workAck{}, nil
	}
	answer := workSolution{nonce: nonce, addr: addr, hash: common.BytesToHash(sum)}
	key := workKey{parent: parent, time: timestamp}
	workMu.Lock()
	workSerial++
	number := workSerial
	current, exists := workPool[key]
	better := !exists || bytes.Compare(answer.hash[:], current.hash[:]) < 0
	if better {
		workPool[key] = answer
	}
	workMu.Unlock()
	if better {
		signalWork()
	}
	return &workAck{Accepted: true, Number: number}, nil
}

