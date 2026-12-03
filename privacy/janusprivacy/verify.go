package janusprivacy

import (
	"embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/big"
)

//go:embed schedule.json
var scheduleFile embed.FS

const (
	traceN      = 256
	evalLog     = 12
	evalN       = 1 << evalLog
	queriesN    = 15
	quotientCap = 1024
	amountLimit = 1 << 24
)

type friLayer struct {
	root                 []byte
	alpha, offset, omega *big.Int
}

type friStep struct {
	left                  uint32
	leftValue, rightValue *big.Int
	leftPath, rightPath   [][]byte
}

type friQuery struct {
	steps      []friStep
	finalIndex uint32
	finalValue *big.Int
	finalPath  [][]byte
}

type friProof struct {
	layers      []friLayer
	finalRoot   []byte
	finalValues []*big.Int
	queries     []friQuery
}

type airRow struct {
	index                       uint32
	a, b, c, d, q               *big.Int
	aNext, bNext, cNext, dNext  *big.Int
	aPath, bPath, cPath, dPath  [][]byte
	aNextPath, bNextPath        [][]byte
	cNextPath, dNextPath, qPath [][]byte
}

type payment struct {
	nullifier, commitment, root, output, fee, payout *big.Int
	aRoot, bRoot, cRoot, dRoot, qRoot, zRoot         []byte
	fri                                              friProof
	air                                              []airRow
}

type mark struct {
	At   int    `json:"at"`
	Role string `json:"role"`
}

type schedule struct {
	Ops       []string `json:"ops"`
	Constants []string `json:"constants"`
	PublicA   []mark   `json:"publicA"`
	PublicB   []mark   `json:"publicB"`
	constants []*big.Int
}

var (
	points  [traceN]*big.Int
	weights [traceN]*big.Int
	shape   schedule
	evalW   = rootOfUnity(evalLog)
	five    = big.NewInt(5)
)

func init() {
	raw, err := scheduleFile.ReadFile("schedule.json")
	if err != nil {
		panic(err)
	}
	if err = json.Unmarshal(raw, &shape); err != nil {
		panic(err)
	}
	shape.constants = make([]*big.Int, len(shape.Constants))
	for i, text := range shape.Constants {
		shape.constants[i], _ = new(big.Int).SetString(text, 10)
	}
	omega := rootOfUnity(8)
	n := big.NewInt(traceN)
	for i := 0; i < traceN; i++ {
		points[i] = pow(omega, big.NewInt(int64(i)))
		weights[i] = inv(mul(n, pow(points[i], big.NewInt(traceN-1))))
	}
}

func lagrange(index int, x, vanish *big.Int) *big.Int {
	inverse := inv(sub(x, points[index]))
	if inverse == nil {
		return nil
	}
	return mul(mul(vanish, inverse), weights[index])
}

func cube(value *big.Int) *big.Int { return mul(mul(value, value), value) }

func residual(row airRow, pubs map[string]*big.Int, x *big.Int) *big.Int {
	vanish := sub(pow(x, big.NewInt(traceN)), big.NewInt(1))
	acc := big.NewInt(0)
	constantCursor := 0
	for i, op := range shape.Ops {
		weight := lagrange(i, x, vanish)
		if weight == nil {
			return nil
		}
		error := add(sub(row.cNext, row.c), sub(row.dNext, row.d))
		switch op {
		case "cube":
			error = add(error, sub(row.aNext, cube(add(row.a, shape.constants[constantCursor]))))
			error = add(error, sub(row.bNext, row.b))
			constantCursor++
		case "addB":
			error = add(error, add(sub(row.aNext, add(row.a, row.b)), sub(row.bNext, row.b)))
		case "subB":
			error = add(error, add(sub(row.aNext, sub(row.a, row.b)), sub(row.bNext, row.b)))
		case "hold":
			error = add(error, add(sub(row.aNext, row.a), sub(row.bNext, row.b)))
		case "setB":
			error = add(add(sub(row.aNext, row.a), sub(row.cNext, row.c)), sub(row.dNext, row.d))
		case "setBD":
			error = add(sub(row.aNext, row.a), sub(row.cNext, row.c))
		case "setC":
			error = add(add(sub(row.aNext, row.a), sub(row.bNext, row.b)), sub(row.dNext, row.d))
		case "zeroA":
			error = add(error, add(sub(row.aNext, big.NewInt(0)), sub(row.bNext, row.b)))
		case "doubleAdd":
			error = add(error, add(sub(row.aNext, add(add(row.a, row.a), row.c)), sub(row.bNext, row.b)))
			error = add(error, mul(row.c, sub(row.c, big.NewInt(1))))
		case "subD":
			error = add(error, add(sub(row.aNext, sub(row.a, row.d)), sub(row.bNext, row.b)))
		case "freeA":
			error = add(sub(row.bNext, row.b), sub(row.cNext, row.c))
			error = add(error, sub(row.dNext, row.d))
		case "fromD":
			error = add(error, add(sub(row.aNext, row.d), sub(row.bNext, row.b)))
		case "setA":
			error = add(error, add(sub(row.aNext, row.b), sub(row.bNext, row.b)))
		case "select":
			aExpect := add(row.a, mul(row.c, sub(row.b, row.a)))
			bExpect := add(row.b, mul(row.c, sub(row.a, row.b)))
			error = add(error, add(sub(row.aNext, aExpect), sub(row.bNext, bExpect)))
			error = add(error, mul(row.c, sub(row.c, big.NewInt(1))))
		default:
			return nil
		}
		acc = add(acc, mul(weight, error))
	}
	for _, mark := range shape.PublicA {
		acc = add(acc, mul(lagrange(mark.At, x, vanish), sub(row.a, pubs[mark.Role])))
	}
	for _, mark := range shape.PublicB {
		acc = add(acc, mul(lagrange(mark.At, x, vanish), sub(row.b, pubs[mark.Role])))
	}
	return mul(acc, inv(vanish))
}

func mix(row airRow, gamma *big.Int) *big.Int {
	mixed := row.q
	scale := new(big.Int).Set(gamma)
	for _, value := range []*big.Int{row.d, row.c, row.b, row.a} {
		mixed = add(value, mul(scale, mixed))
		scale = mul(scale, gamma)
	}
	return mixed
}

// Verify reports whether a packed private-payment proof checks without the note.
func Verify(input []byte) bool {
	proof, err := parsePayment(input)
	if err != nil || proof.fee.Cmp(big.NewInt(amountLimit)) >= 0 || proof.payout.Cmp(big.NewInt(amountLimit)) >= 0 {
		return false
	}
	transcript := hex.EncodeToString(proof.aRoot) + hex.EncodeToString(proof.bRoot) + hex.EncodeToString(proof.cRoot) + hex.EncodeToString(proof.dRoot) + hex.EncodeToString(proof.qRoot)
	gamma := hashField(transcript)
	if !verifyLowDegree(&proof.fri, evalN, quotientCap, transcript+hex.EncodeToString(proof.zRoot)) {
		return false
	}
	pubs := map[string]*big.Int{
		"nullifier": proof.nullifier, "commitment": proof.commitment, "root": proof.root,
		"output": proof.output, "zero": big.NewInt(0), "balance": big.NewInt(0),
		"fee": proof.fee, "payout": proof.payout,
	}
	if len(proof.air) != queriesN || len(proof.fri.queries) != queriesN {
		return false
	}
	for i, row := range proof.air {
		next := (row.index + evalN/traceN) % evalN
		roots := [][]byte{proof.aRoot, proof.bRoot, proof.cRoot, proof.dRoot}
		values := []*big.Int{row.a, row.b, row.c, row.d}
		nexts := []*big.Int{row.aNext, row.bNext, row.cNext, row.dNext}
		paths := [][][]byte{row.aPath, row.bPath, row.cPath, row.dPath}
		nextPaths := [][][]byte{row.aNextPath, row.bNextPath, row.cNextPath, row.dNextPath}
		for column := 0; column < 4; column++ {
			if !check(roots[column], row.index, values[column], paths[column]) {
				return false
			}
			if !check(roots[column], next, nexts[column], nextPaths[column]) {
				return false
			}
		}
		if !check(proof.qRoot, row.index, row.q, row.qPath) {
			return false
		}
		x := mul(five, pow(evalW, new(big.Int).SetUint64(uint64(row.index))))
		openedQ := residual(row, pubs, x)
		if openedQ == nil || openedQ.Cmp(row.q) != 0 {
			return false
		}
		opened := mix(row, gamma)
		step := proof.fri.queries[i].steps[0]
		if step.left != row.index || step.leftValue.Cmp(opened) != 0 || !check(proof.zRoot, row.index, opened, step.leftPath) {
			return false
		}
	}
	return true
}

// Run is the block-program check. A bad proof is rejected instead of returning a false bit a contract could ignore.
func Run(input []byte) ([]byte, error) {
	if !Verify(input) {
		return nil, errors.New("private proof rejected")
	}
	return []byte{1}, nil
}

type cursor struct {
	b []byte
	i int
}

func (c *cursor) take(n int) ([]byte, error) {
	if c.i+n > len(c.b) {
		return nil, errors.New("short proof")
	}
	out := c.b[c.i : c.i+n]
	c.i += n
	return out, nil
}

func (c *cursor) u32() (uint32, error) {
	raw, err := c.take(4)
	if err != nil {
		return 0, err
	}
	return binary.BigEndian.Uint32(raw), nil
}

func (c *cursor) field() (*big.Int, error) {
	raw, err := c.take(8)
	if err != nil {
		return nil, err
	}
	return new(big.Int).SetBytes(raw), nil
}

func (c *cursor) hash() ([]byte, error) {
	raw, err := c.take(32)
	if err != nil {
		return nil, err
	}
	out := make([]byte, 32)
	copy(out, raw)
	return out, nil
}

func (c *cursor) path() ([][]byte, error) {
	count, err := c.u32()
	if err != nil || count > 16 {
		return nil, errors.New("bad path")
	}
	out := make([][]byte, count)
	for i := range out {
		out[i], err = c.hash()
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func parsePayment(input []byte) (*payment, error) {
	c := cursor{b: input}
	var proof payment
	var err error
	if proof.nullifier, err = c.field(); err != nil {
		return nil, err
	}
	if proof.commitment, err = c.field(); err != nil {
		return nil, err
	}
	if proof.root, err = c.field(); err != nil {
		return nil, err
	}
	if proof.output, err = c.field(); err != nil {
		return nil, err
	}
	if proof.fee, err = c.field(); err != nil {
		return nil, err
	}
	if proof.payout, err = c.field(); err != nil {
		return nil, err
	}
	for _, dest := range []*[]byte{&proof.aRoot, &proof.bRoot, &proof.cRoot, &proof.dRoot, &proof.qRoot, &proof.zRoot} {
		if *dest, err = c.hash(); err != nil {
			return nil, err
		}
	}
	layers, err := c.u32()
	if err != nil || layers > 16 {
		return nil, errors.New("bad layers")
	}
	proof.fri.layers = make([]friLayer, layers)
	for i := range proof.fri.layers {
		if proof.fri.layers[i].root, err = c.hash(); err != nil {
			return nil, err
		}
		if proof.fri.layers[i].alpha, err = c.field(); err != nil {
			return nil, err
		}
		if proof.fri.layers[i].offset, err = c.field(); err != nil {
			return nil, err
		}
		if proof.fri.layers[i].omega, err = c.field(); err != nil {
			return nil, err
		}
	}
	if proof.fri.finalRoot, err = c.hash(); err != nil {
		return nil, err
	}
	finalCount, err := c.u32()
	if err != nil || finalCount > 64 {
		return nil, errors.New("bad final")
	}
	proof.fri.finalValues = make([]*big.Int, finalCount)
	for i := range proof.fri.finalValues {
		if proof.fri.finalValues[i], err = c.field(); err != nil {
			return nil, err
		}
	}
	queryCount, err := c.u32()
	if err != nil || queryCount > 32 {
		return nil, errors.New("bad queries")
	}
	proof.fri.queries = make([]friQuery, queryCount)
	for i := range proof.fri.queries {
		steps, err := c.u32()
		if err != nil || steps > 16 {
			return nil, errors.New("bad steps")
		}
		proof.fri.queries[i].steps = make([]friStep, steps)
		for s := range proof.fri.queries[i].steps {
			step := &proof.fri.queries[i].steps[s]
			if step.left, err = c.u32(); err != nil {
				return nil, err
			}
			if step.leftValue, err = c.field(); err != nil {
				return nil, err
			}
			if step.leftPath, err = c.path(); err != nil {
				return nil, err
			}
			if step.rightValue, err = c.field(); err != nil {
				return nil, err
			}
			if step.rightPath, err = c.path(); err != nil {
				return nil, err
			}
		}
		if proof.fri.queries[i].finalIndex, err = c.u32(); err != nil {
			return nil, err
		}
		if proof.fri.queries[i].finalValue, err = c.field(); err != nil {
			return nil, err
		}
		if proof.fri.queries[i].finalPath, err = c.path(); err != nil {
			return nil, err
		}
	}
	airCount, err := c.u32()
	if err != nil || airCount > 32 {
		return nil, errors.New("bad air")
	}
	proof.air = make([]airRow, airCount)
	for i := range proof.air {
		row := &proof.air[i]
		if row.index, err = c.u32(); err != nil {
			return nil, err
		}
		if row.a, err = c.field(); err != nil {
			return nil, err
		}
		if row.aPath, err = c.path(); err != nil {
			return nil, err
		}
		if row.aNext, err = c.field(); err != nil {
			return nil, err
		}
		if row.aNextPath, err = c.path(); err != nil {
			return nil, err
		}
		if row.b, err = c.field(); err != nil {
			return nil, err
		}
		if row.bPath, err = c.path(); err != nil {
			return nil, err
		}
		if row.bNext, err = c.field(); err != nil {
			return nil, err
		}
		if row.bNextPath, err = c.path(); err != nil {
			return nil, err
		}
		if row.c, err = c.field(); err != nil {
			return nil, err
		}
		if row.cPath, err = c.path(); err != nil {
			return nil, err
		}
		if row.cNext, err = c.field(); err != nil {
			return nil, err
		}
		if row.cNextPath, err = c.path(); err != nil {
			return nil, err
		}
		if row.d, err = c.field(); err != nil {
			return nil, err
		}
		if row.dPath, err = c.path(); err != nil {
			return nil, err
		}
		if row.dNext, err = c.field(); err != nil {
			return nil, err
		}
		if row.dNextPath, err = c.path(); err != nil {
			return nil, err
		}
		if row.q, err = c.field(); err != nil {
			return nil, err
		}
		if row.qPath, err = c.path(); err != nil {
			return nil, err
		}
	}
	if c.i != len(c.b) {
		return nil, errors.New("extra proof bytes")
	}
	return &proof, nil
}
