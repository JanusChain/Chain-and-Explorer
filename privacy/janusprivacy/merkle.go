package janusprivacy

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"math/big"
)

func sha(parts ...[]byte) []byte {
	hash := sha256.New()
	for _, part := range parts {
		hash.Write(part)
	}
	return hash.Sum(nil)
}

func leaf(index uint32, value *big.Int) []byte {
	var idx [4]byte
	binary.BigEndian.PutUint32(idx[:], index)
	return sha([]byte("JANUS leaf v1"), idx[:], fieldBytes(value))
}

func commit(values []*big.Int) []byte {
	level := make([][]byte, len(values))
	for i, value := range values {
		level[i] = leaf(uint32(i), value)
	}
	for len(level) > 1 {
		next := make([][]byte, len(level)/2)
		for i := 0; i < len(level); i += 2 {
			next[i/2] = sha(level[i], level[i+1])
		}
		level = next
	}
	return level[0]
}

func check(root []byte, index uint32, value *big.Int, path [][]byte) bool {
	hash := leaf(index, value)
	cursor := index
	for _, sibling := range path {
		if len(sibling) != 32 {
			return false
		}
		if cursor&1 == 1 {
			hash = sha(sibling, hash)
		} else {
			hash = sha(hash, sibling)
		}
		cursor >>= 1
	}
	return bytes.Equal(hash, root)
}
