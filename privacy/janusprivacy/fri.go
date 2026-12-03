package janusprivacy

import (
	"encoding/hex"
	"math/big"
)

func challenge(transcript, label string) *big.Int {
	digest := sha([]byte(transcript), []byte(label))
	return new(big.Int).Mod(new(big.Int).SetBytes(digest[:16]), prime)
}

func hashField(label string) *big.Int {
	digest := sha([]byte(label))
	return new(big.Int).Mod(new(big.Int).SetBytes(digest[:8]), prime)
}

func verifyLowDegree(proof *friProof, domainSize, degreeBound int, transcript string) bool {
	spoken := transcript
	for _, layer := range proof.layers {
		alpha := challenge(spoken+hex.EncodeToString(layer.root), "fri")
		if alpha.Cmp(layer.alpha) != 0 || len(layer.root) != 32 {
			return false
		}
		spoken += hex.EncodeToString(layer.root)
	}
	if len(proof.finalValues) < 2 || len(proof.finalValues)&(len(proof.finalValues)-1) != 0 {
		return false
	}
	size := domainSize
	bound := degreeBound
	for range proof.layers {
		if bound <= 8 {
			return false
		}
		size >>= 1
		bound = (bound + 1) / 2
		if size == 0 {
			return false
		}
	}
	if size != len(proof.finalValues) {
		return false
	}
	if !bytesEqual(commit(proof.finalValues), proof.finalRoot) {
		return false
	}
	twoInv := inv(big.NewInt(2))
	for _, query := range proof.queries {
		var cursor *big.Int
		for i, step := range query.steps {
			layer := proof.layers[i]
			half := domainSize >> (i + 1)
			if !check(layer.root, step.left, step.leftValue, step.leftPath) {
				return false
			}
			if !check(layer.root, step.left+uint32(half), step.rightValue, step.rightPath) {
				return false
			}
			x := mul(layer.offset, pow(layer.omega, new(big.Int).SetUint64(uint64(step.left))))
			if x.Sign() == 0 {
				return false
			}
			even := mul(add(step.leftValue, step.rightValue), twoInv)
			odd := mul(sub(step.leftValue, step.rightValue), mul(twoInv, inv(x)))
			folded := add(even, mul(layer.alpha, odd))
			cursor = folded
			if i+1 < len(query.steps) {
				next := query.steps[i+1]
				if next.leftValue.Cmp(folded) != 0 && next.rightValue.Cmp(folded) != 0 {
					return false
				}
			}
		}
		if cursor == nil || query.finalValue.Cmp(cursor) != 0 {
			return false
		}
		if !check(proof.finalRoot, query.finalIndex, query.finalValue, query.finalPath) {
			return false
		}
	}
	return len(proof.queries) > 0
}

func bytesEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
