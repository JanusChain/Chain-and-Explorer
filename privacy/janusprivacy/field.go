package janusprivacy

import "math/big"

var prime = new(big.Int).SetBytes([]byte{
	0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01,
})

func mod(value *big.Int) *big.Int {
	out := new(big.Int).Mod(value, prime)
	if out.Sign() < 0 {
		out.Add(out, prime)
	}
	return out
}

func add(a, b *big.Int) *big.Int { return mod(new(big.Int).Add(a, b)) }
func sub(a, b *big.Int) *big.Int { return mod(new(big.Int).Sub(a, b)) }
func mul(a, b *big.Int) *big.Int { return mod(new(big.Int).Mul(a, b)) }

func pow(base, exp *big.Int) *big.Int {
	result := big.NewInt(1)
	b := mod(base)
	e := new(big.Int).Set(exp)
	for e.Sign() > 0 {
		if e.Bit(0) == 1 {
			result = mul(result, b)
		}
		b = mul(b, b)
		e.Rsh(e, 1)
	}
	return result
}

func inv(value *big.Int) *big.Int {
	if mod(value).Sign() == 0 {
		return nil
	}
	return pow(value, new(big.Int).Sub(prime, big.NewInt(2)))
}

func rootOfUnity(logSize int) *big.Int {
	shift := new(big.Int).Lsh(big.NewInt(1), 32)
	exponent := new(big.Int).Div(new(big.Int).Sub(prime, big.NewInt(1)), shift)
	generator := pow(big.NewInt(7), exponent)
	return pow(generator, new(big.Int).Lsh(big.NewInt(1), uint(32-logSize)))
}

func fieldBytes(value *big.Int) []byte {
	raw := mod(value).Bytes()
	out := make([]byte, 8)
	copy(out[8-len(raw):], raw)
	return out
}
