"""Check an Ethereum personal_sign. No extra packages."""

from __future__ import annotations

ADMIN_ADDRESS = "0x4526505298ca44ffbc95df617a72786c37e41d74"

_P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F
_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
_GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798
_GY = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8
_RHO = [
    [0, 36, 3, 41, 18],
    [1, 44, 10, 45, 2],
    [62, 6, 43, 15, 61],
    [28, 55, 25, 21, 56],
    [27, 20, 39, 8, 14],
]
_ROUND = [
    0x0000000000000001, 0x0000000000008082, 0x800000000000808A, 0x8000000080008000,
    0x000000000000808B, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
    0x000000000000008A, 0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
    0x000000008000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003,
    0x8000000000008002, 0x8000000000000080, 0x000000000000800A, 0x800000008000000A,
    0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
]


def keccak256(data: bytes) -> bytes:
    rate = 136
    state = [0] * 25
    offset = 0
    block = bytearray(rate)
    while offset < len(data):
        take = min(rate, len(data) - offset)
        block[:take] = data[offset : offset + take]
        if take == rate:
            _absorb(state, block)
            offset += take
        else:
            block[take] = 0x01
            for i in range(take + 1, rate):
                block[i] = 0
            block[-1] |= 0x80
            _absorb(state, block)
            offset = len(data)
    if len(data) % rate == 0:
        block = bytearray(rate)
        block[0] = 0x01
        block[-1] = 0x80
        _absorb(state, block)
    out = bytearray()
    while len(out) < 32:
        for i in range(rate // 8):
            out += state[i].to_bytes(8, "little")
        if len(out) >= 32:
            break
        _permute(state)
    return bytes(out[:32])


def _absorb(flat: list[int], block: bytearray) -> None:
    state = [[flat[x + 5 * y] for y in range(5)] for x in range(5)]
    for i in range(len(block) // 8):
        x, y = i % 5, i // 5
        state[x][y] ^= int.from_bytes(block[i * 8 : (i + 1) * 8], "little")
    _permute(state)
    for x in range(5):
        for y in range(5):
            flat[x + 5 * y] = state[x][y]


def _rot(value: int, shift: int) -> int:
    shift %= 64
    if shift == 0:
        return value & 0xFFFFFFFFFFFFFFFF
    return ((value << shift) | (value >> (64 - shift))) & 0xFFFFFFFFFFFFFFFF


def _permute(state: list[list[int]]) -> None:
    for round_index in range(24):
        column = [state[x][0] ^ state[x][1] ^ state[x][2] ^ state[x][3] ^ state[x][4] for x in range(5)]
        diagonal = [column[(x - 1) % 5] ^ _rot(column[(x + 1) % 5], 1) for x in range(5)]
        for x in range(5):
            for y in range(5):
                state[x][y] ^= diagonal[x]
        moved = [[0] * 5 for _ in range(5)]
        for x in range(5):
            for y in range(5):
                moved[y][(2 * x + 3 * y) % 5] = _rot(state[x][y], _RHO[x][y])
        for x in range(5):
            for y in range(5):
                state[x][y] = moved[x][y] ^ ((~moved[(x + 1) % 5][y]) & moved[(x + 2) % 5][y])
        state[0][0] ^= _ROUND[round_index]


def _inv(value: int, mod: int) -> int:
    return pow(value, -1, mod)


def _add(p1, p2):
    if p1 is None:
        return p2
    if p2 is None:
        return p1
    x1, y1 = p1
    x2, y2 = p2
    if x1 == x2 and (y1 + y2) % _P == 0:
        return None
    if x1 == x2 and y1 == y2:
        slope = (3 * x1 * x1) * _inv(2 * y1 % _P, _P) % _P
    else:
        slope = (y2 - y1) * _inv((x2 - x1) % _P, _P) % _P
    x3 = (slope * slope - x1 - x2) % _P
    y3 = (slope * (x1 - x3) - y1) % _P
    return x3, y3


def _mul(scalar: int, point):
    result = None
    current = point
    while scalar:
        if scalar & 1:
            result = _add(result, current)
        current = _add(current, current)
        scalar >>= 1
    return result


def _decompress(x: int, odd: bool):
    y2 = (pow(x, 3, _P) + 7) % _P
    y = pow(y2, (_P + 1) // 4, _P)
    if (y & 1) != odd:
        y = (-y) % _P
    return x, y


def personal_hash(message: bytes) -> bytes:
    prefix = b"\x19Ethereum Signed Message:\n" + str(len(message)).encode()
    return keccak256(prefix + message)


def recover_address(message: bytes, signature: bytes) -> str | None:
    if len(signature) != 65:
        return None
    r = int.from_bytes(signature[:32], "big")
    s = int.from_bytes(signature[32:64], "big")
    v = signature[64]
    if v >= 27:
        v -= 27
    if v not in (0, 1) or not (1 <= r < _N) or not (1 <= s < _N):
        return None
    digest = int.from_bytes(personal_hash(message), "big")
    try:
        point = _decompress(r, v == 1)
    except ValueError:
        return None
    if pow(point[1], 2, _P) != (pow(point[0], 3, _P) + 7) % _P:
        return None
    left = _mul(s, point)
    right = _mul(digest, (_GX, _GY))
    if right is None:
        return None
    mixed = _add(left, (right[0], (-right[1]) % _P))
    public = _mul(_inv(r, _N), mixed)
    if public is None:
        return None
    raw = public[0].to_bytes(32, "big") + public[1].to_bytes(32, "big")
    return "0x" + keccak256(raw)[-20:].hex()


def sign_for_test(secret: int, message: bytes) -> bytes:
    digest = int.from_bytes(personal_hash(message), "big")
    k = (secret * 3 + 17) % _N
    if k == 0:
        k = 1
    point = _mul(k, (_GX, _GY))
    r = point[0] % _N
    s = (_inv(k, _N) * (digest + r * secret)) % _N
    if s > _N // 2:
        s = _N - s
        odd = point[1] % 2 == 0
    else:
        odd = point[1] % 2 == 1
    return r.to_bytes(32, "big") + s.to_bytes(32, "big") + bytes([27 + int(odd)])


def address_from_secret(secret: int) -> str:
    point = _mul(secret, (_GX, _GY))
    raw = point[0].to_bytes(32, "big") + point[1].to_bytes(32, "big")
    return "0x" + keccak256(raw)[-20:].hex()
