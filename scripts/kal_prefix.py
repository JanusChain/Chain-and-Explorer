#!/usr/bin/env python3
"""Point this chain at Janus.

Account addresses use the JAN label. The 20-byte account id is unchanged, so the
number of possible addresses stays the same. The 18-decimal unit is named JANUS.
"""
import re
import sys
from pathlib import Path

PREFIX = "JAN"
ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
ADDR = re.compile(r"(?<![A-Za-z0-9])Q([0-9a-fA-F]{40})(?![A-Za-z0-9])")


def patch_text(path: Path, pairs: list[tuple[str, ...]]) -> bool:
    file = ROOT / path
    text = file.read_text()
    original = text
    for item in pairs:
        old, new, *done = item
        if old not in text:
            if new in text or any(marker in text for marker in done):
                continue
            raise SystemExit(f"Could not patch {path}: missing expected text")
        text = text.replace(old, new)
    if text != original:
        file.write_text(text)
        return True
    return False


def patch_go_qrl() -> bool:
    changed = False
    changed |= patch_text(
        Path("src/go-qrl/common/hexutil/hexutil.go"),
        [
            ('PrefixQ  = "Q"', f'PrefixQ  = "{PREFIX}"'),
            (
                'ErrMissingPrefixQ = &decError{"hex string without Q prefix"}',
                'ErrMissingPrefixQ = &decError{"hex string without JAN prefix"}',
            ),
            (
                "b, err := hex.DecodeString(input[1:])",
                "b, err := hex.DecodeString(input[len(PrefixQ):])",
                "addressLabelLen(input)",
            ),
            (
                """\tenc := make([]byte, len(b)*2+1)
\tcopy(enc, PrefixQ)
\thex.Encode(enc[1:], b)""",
                """\tenc := make([]byte, len(b)*2+len(PrefixQ))
\tcopy(enc, PrefixQ)
\thex.Encode(enc[len(PrefixQ):], b)""",
            ),
            (
                """func hasQPrefix(input string) bool {
\treturn len(input) >= 1 && input[0] == 'Q'
}""",
                """func hasQPrefix(input string) bool {
\treturn len(input) >= len(PrefixQ) && input[:len(PrefixQ)] == PrefixQ
}""",
                "return addressLabelLen(input) > 0",
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/common/hexutil/json.go"),
        [
            (
                """\tresult := make([]byte, len(b)*2+1)
\tcopy(result, PrefixQ)
\thex.Encode(result[1:], b)""",
                """\tresult := make([]byte, len(b)*2+len(PrefixQ))
\tcopy(result, PrefixQ)
\thex.Encode(result[len(PrefixQ):], b)""",
            ),
            (
                """func bytesHaveQPrefix(input []byte) bool {
\treturn len(input) >= 1 && input[0] == 'Q'
}""",
                """func bytesHaveQPrefix(input []byte) bool {
\treturn len(input) >= len(PrefixQ) && string(input[:len(PrefixQ)]) == PrefixQ
}""",
                "input[0] == 'Q'",
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/common/bytes.go"),
        [
            (
                """// hasQPrefix validates str begins with 'Q'.
func hasQPrefix(str string) bool {
\treturn len(str) >= 1 && str[0] == 'Q'
}""",
                """// hasQPrefix validates str begins with the Janus address label.
func hasQPrefix(str string) bool {
\treturn len(str) >= 3 && str[0] == 'J' && str[1] == 'A' && str[2] == 'N'
}""",
                "func addressLabelLen(str string) int",
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/common/types.go"),
        [
            (
                'NewAddressFromString("Qffffffffffffffffffffffffffffffffffffffff")',
                'NewAddressFromString("JANffffffffffffffffffffffffffffffffffffffff")',
            ),
            (
                "hex.DecodeString(hexaddr[1:])",
                "hex.DecodeString(hexaddr[len(hexutil.PrefixQ):])",
                "addressLabelLen(hexaddr)",
            ),
            ("\ts = s[1:]", "\ts = s[len(hexutil.PrefixQ):]", "n := addressLabelLen(s)"),
            (
                """func (a *Address) checksumHex() []byte {
\tbuf := a.hex()

\t// compute checksum
\tsha := sha3.NewLegacyKeccak256()
\tsha.Write(buf[1:])
\thash := sha.Sum(nil)
\tfor i := 1; i < len(buf); i++ {
\t\thashByte := hash[(i-1)/2]
\t\tif (i+1)%2 == 0 {
\t\t\thashByte = hashByte >> 4
\t\t} else {
\t\t\thashByte &= 0xf
\t\t}
\t\tif buf[i] > '9' && hashByte > 7 {
\t\t\tbuf[i] -= 32
\t\t}
\t}
\treturn buf[:]
}

func (a Address) hex() []byte {
\tvar buf [len(a)*2 + 1]byte
\tcopy(buf[:1], hexutil.PrefixQ)
\thex.Encode(buf[1:], a[:])
\treturn buf[:]
}""",
                """func (a *Address) checksumHex() []byte {
\tbuf := a.hex()
\toff := len(hexutil.PrefixQ)

\t// compute checksum over the hex body, not the JAN label
\tsha := sha3.NewLegacyKeccak256()
\tsha.Write(buf[off:])
\thash := sha.Sum(nil)
\tfor i := off; i < len(buf); i++ {
\t\tj := i - off
\t\thashByte := hash[j/2]
\t\tif j%2 == 0 {
\t\t\thashByte = hashByte >> 4
\t\t} else {
\t\t\thashByte &= 0xf
\t\t}
\t\tif buf[i] > '9' && hashByte > 7 {
\t\t\tbuf[i] -= 32
\t\t}
\t}
\treturn buf[:]
}

func (a Address) hex() []byte {
\tprefix := hexutil.PrefixQ
\tbuf := make([]byte, len(prefix)+len(a)*2)
\tcopy(buf, prefix)
\thex.Encode(buf[len(prefix):], a[:])
\treturn buf
}""",
            ),
        ],
    )
    return changed


def relax_legacy_q() -> bool:
    """Accept the old Q label as well as JAN. New accounts still print JAN.

    The consensus client parses a built-in burn address that still starts with Q.
    Rejecting that label makes the validator exit before it can propose.
    """
    changed = False
    changed |= patch_text(
        Path("src/go-qrl/common/hexutil/hexutil.go"),
        [
            (
                """func DecodeQ(input string) ([]byte, error) {
	if len(input) == 0 {
		return nil, ErrEmptyString
	}
	if !hasQPrefix(input) {
		return nil, ErrMissingPrefixQ
	}
	b, err := hex.DecodeString(input[len(PrefixQ):])
	if err != nil {
		err = mapError(err)
	}
	return b, err
}""",
                """func addressLabelLen(input string) int {
	if len(input) >= len(PrefixQ) && input[:len(PrefixQ)] == PrefixQ {
		return len(PrefixQ)
	}
	if len(input) >= 1 && input[0] == 'Q' {
		return 1
	}
	return 0
}

func DecodeQ(input string) ([]byte, error) {
	if len(input) == 0 {
		return nil, ErrEmptyString
	}
	n := addressLabelLen(input)
	if n == 0 {
		return nil, ErrMissingPrefixQ
	}
	b, err := hex.DecodeString(input[n:])
	if err != nil {
		err = mapError(err)
	}
	return b, err
}""",
            ),
            (
                """func hasQPrefix(input string) bool {
	return len(input) >= len(PrefixQ) && input[:len(PrefixQ)] == PrefixQ
}""",
                """func hasQPrefix(input string) bool {
	return addressLabelLen(input) > 0
}""",
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/common/hexutil/json.go"),
        [
            (
                """func bytesHaveQPrefix(input []byte) bool {
	return len(input) >= len(PrefixQ) && string(input[:len(PrefixQ)]) == PrefixQ
}""",
                """func bytesHaveQPrefix(input []byte) bool {
	if len(input) >= len(PrefixQ) && string(input[:len(PrefixQ)]) == PrefixQ {
		return true
	}
	return len(input) >= 1 && input[0] == 'Q'
}""",
            ),
            (
                """	if bytesHaveQPrefix(input) {
		input = input[1:]
	} else if wantPrefix {""",
                """	if len(input) >= len(PrefixQ) && string(input[:len(PrefixQ)]) == PrefixQ {
		input = input[len(PrefixQ):]
	} else if len(input) >= 1 && input[0] == 'Q' {
		input = input[1:]
	} else if wantPrefix {""",
                "input = input[len(PrefixQ):]",
            ),
            (
                """	if bytesHaveQPrefix(input) {
		input = input[len(PrefixQ):]
	} else if wantPrefix {""",
                """	if len(input) >= len(PrefixQ) && string(input[:len(PrefixQ)]) == PrefixQ {
		input = input[len(PrefixQ):]
	} else if len(input) >= 1 && input[0] == 'Q' {
		input = input[1:]
	} else if wantPrefix {""",
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/common/bytes.go"),
        [
            (
                """// hasQPrefix validates str begins with the Janus address label.
func hasQPrefix(str string) bool {
	return len(str) >= 3 && str[0] == 'J' && str[1] == 'A' && str[2] == 'N'
}""",
                """// addressLabelLen returns the display label length in front of the 40 hex chars.
// JAN is the label this chain prints. Q is the older label for the same 20 bytes.
func addressLabelLen(str string) int {
	if len(str) >= 3 && str[0] == 'J' && str[1] == 'A' && str[2] == 'N' {
		return 3
	}
	if len(str) >= 3 && str[0] == 'K' && str[1] == 'A' && str[2] == 'L' {
		return 3
	}
	if len(str) >= 1 && str[0] == 'Q' {
		return 1
	}
	return 0
}

// hasQPrefix validates str begins with JAN or the older Q label.
func hasQPrefix(str string) bool {
	return addressLabelLen(str) > 0
}""",
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/common/types.go"),
        [
            (
                """func NewAddressFromString(hexaddr string) (Address, error) {
	if !IsAddress(hexaddr) {
		return Address{}, ErrInvalidAddress
	}
	rawAddr, _ := hex.DecodeString(hexaddr[len(hexutil.PrefixQ):])
	return BytesToAddress(rawAddr), nil
}""",
                """func NewAddressFromString(hexaddr string) (Address, error) {
	n := addressLabelLen(hexaddr)
	if n == 0 || !IsAddress(hexaddr) {
		return Address{}, ErrInvalidAddress
	}
	rawAddr, _ := hex.DecodeString(hexaddr[n:])
	return BytesToAddress(rawAddr), nil
}""",
            ),
            (
                """func IsAddress(s string) bool {
	if !hasQPrefix(s) {
		return false
	}
	s = s[len(hexutil.PrefixQ):]

	return len(s) == 2*AddressLength && isHex(s)
}""",
                """func IsAddress(s string) bool {
	n := addressLabelLen(s)
	if n == 0 {
		return false
	}
	s = s[n:]

	return len(s) == 2*AddressLength && isHex(s)
}""",
            ),
            (
                """	rawAddr, _ := hex.DecodeString(hexaddr[len(hexutil.PrefixQ):])
	return &MixedcaseAddress{addr: BytesToAddress(rawAddr), original: hexaddr}, nil""",
                """	n := addressLabelLen(hexaddr)
	rawAddr, _ := hex.DecodeString(hexaddr[n:])
	return &MixedcaseAddress{addr: BytesToAddress(rawAddr), original: hexaddr}, nil""",
            ),
        ],
    )
    return changed


def patch_unit() -> bool:
    """Rename the printed 18-decimal unit to JANUS.

    The multiplier stays 10^18. RPC method names stay as they are, because the
    status script and the consensus client call them. The signed-message prefix
    stays as it is, because that text is hashed into a signature.
    """
    changed = False
    changed |= patch_text(
        Path("src/go-qrl/params/denomination.go"),
        [
            (
                "\tQuanta = 1e18\n)",
                "\tQuanta = 1e18\n\tJanus  = Quanta\n)",
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/internal/qrlapi/api.go"),
        [
            (
                'fmt.Errorf("tx fee (%.2f quanta) exceeds the configured cap (%.2f quanta)"',
                'fmt.Errorf("tx fee (%.2f JANUS) exceeds the configured cap (%.2f JANUS)"',
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/cmd/utils/flags.go"),
        [
            ('Usage:    "QRL mainnet",', 'Usage:    "Janus",'),
            (
                '"Sets a cap on transaction fee (in quanta)',
                '"Sets a cap on transaction fee (in JANUS)',
            ),
            (
                '"Maximum peer count", "QRL", qrlPeers',
                '"Maximum peer count", "JANUS", qrlPeers',
            ),
            (
                'Fatalf("Failed to register the QRL service: %v", err)',
                'Fatalf("Failed to register the Janus service: %v", err)',
            ),
            (
                'Fatalf("Failed to register the QRL Stats service: %v", err)',
                'Fatalf("Failed to register the Janus stats service: %v", err)',
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/internal/flags/categories.go"),
        [('QRLCategory        = "QRL"', 'QRLCategory        = "JANUS"')],
    )
    changed |= patch_text(
        Path("src/go-qrl/cmd/gqrl/main.go"),
        [
            (
                'log.Info("Starting Gqrl on QRL mainnet...")',
                'log.Info("Starting Janus...")',
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/console/console.go"),
        [
            (
                "Welcome to the QRL JavaScript console!",
                "Welcome to the Janus JavaScript console!",
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/cmd/gqrl/consolecmd_test.go"),
        [
            (
                "Welcome to the QRL JavaScript console!",
                "Welcome to the Janus JavaScript console!",
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/qrl/backend.go"),
        [
            (
                'log.Info("Initialising QRL protocol"',
                'log.Info("Initialising Janus"',
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/qrl/handler.go"),
        [('log.Info("QRL protocol stopped")', 'log.Info("Janus stopped")')],
    )
    changed |= patch_text(
        Path("src/go-qrl/internal/jsre/deps/web3.js"),
        [
            (
                "    'quanta',\n    'grand',",
                "    'quanta',\n    'janus',\n    'grand',",
            ),
            (
                "    'quanta':   '1000000000000000000',\n    'kquanta':",
                "    'quanta':   '1000000000000000000',\n    'janus':    '1000000000000000000',\n    'kquanta':",
            ),
            (
                "unit.toLowerCase() : 'quanta'",
                "unit.toLowerCase() : 'janus'",
            ),
        ],
    )
    return changed


def patch_qrysm_replace() -> None:
    gomod = ROOT / "src/qrysm/go.mod"
    text = gomod.read_text()
    needle = "replace github.com/theQRL/go-qrl => ../go-qrl\n"
    if needle in text:
        return
    if not text.endswith("\n"):
        text += "\n"
    gomod.write_text(text + "\n" + needle)


def rewrite_file(path: Path) -> None:
    if not path.is_file():
        return
    text = path.read_text(errors="replace")
    updated = ADDR.sub(lambda m: PREFIX + m.group(1), text)
    if updated != text:
        path.write_text(updated)


def rewrite_known_files() -> None:
    for rel in (
        "secrets/deployer.address",
        "output/metadata/genesis.json",
        "output/metadata/config.yaml",
    ):
        rewrite_file(ROOT / rel)
    keystore = ROOT / "secrets/deployer/keystore"
    if keystore.is_dir():
        for path in keystore.iterdir():
            new_name = ADDR.sub(lambda m: PREFIX + m.group(1), path.name)
            if new_name != path.name:
                path.rename(path.with_name(new_name))


def rename_peer_lines() -> bool:
    """Print peer lines as jannode:// and jan:. Still read the older spellings."""
    changed = False
    changed |= patch_text(
        Path("src/go-qrl/p2p/qnode/node.go"),
        [
            (
                'var errMissingPrefix = errors.New("missing \'qnr:\' prefix for base64-encoded record")',
                'var errMissingPrefix = errors.New("missing \'jan:\' prefix for base64-encoded record")',
            ),
            (
                """func Parse(validSchemes qnr.IdentityScheme, input string) (*Node, error) {
	if strings.HasPrefix(input, "qnode://") {
		return ParseV4(input)
	}
	if !strings.HasPrefix(input, "qnr:") {
		return nil, errMissingPrefix
	}
	bin, err := base64.RawURLEncoding.DecodeString(input[4:])""",
                """func Parse(validSchemes qnr.IdentityScheme, input string) (*Node, error) {
	// janus-peer-scheme: jannode:// and jan: are the lines this chain prints.
	if strings.HasPrefix(input, "jannode://") || strings.HasPrefix(input, "kalnode://") || strings.HasPrefix(input, "qnode://") {
		return ParseV4(input)
	}
	recordPrefix := 0
	if strings.HasPrefix(input, "jan:") || strings.HasPrefix(input, "kal:") || strings.HasPrefix(input, "qnr:") {
		recordPrefix = 4
	}
	if recordPrefix == 0 {
		return nil, errMissingPrefix
	}
	bin, err := base64.RawURLEncoding.DecodeString(input[recordPrefix:])""",
            ),
            (
                '\treturn "qnr:" + b64',
                '\treturn "jan:" + b64',
            ),
        ],
    )
    changed |= patch_text(
        Path("src/go-qrl/p2p/qnode/urlv4.go"),
        [
            (
                'incompleteNodeURL = regexp.MustCompile("(?i)^(?:qnode://)?([0-9a-f]+)$")',
                'incompleteNodeURL = regexp.MustCompile("(?i)^(?:(?:jannode|kalnode|qnode)://)?([0-9a-f]+)$")',
            ),
            (
                """	if u.Scheme != "qnode" {
		return nil, errors.New("invalid URL scheme, want \\"qnode\\"")
	}""",
                """	if u.Scheme != "jannode" && u.Scheme != "kalnode" && u.Scheme != "qnode" {
		return nil, errors.New("invalid URL scheme, want \\"jannode\\"")
	}""",
            ),
            (
                'u := url.URL{Scheme: "qnode"}',
                'u := url.URL{Scheme: "jannode"}',
            ),
        ],
    )
    return changed


def main() -> None:
    go_qrl = ROOT / "src/go-qrl"
    if not (go_qrl / "common/types.go").is_file():
        raise SystemExit("go-qrl source is missing. Run scripts/01-clone-sources.sh first.")
    changed = patch_go_qrl()
    changed |= relax_legacy_q()
    changed |= rename_peer_lines()
    changed |= patch_unit()
    if (ROOT / "src/qrysm/go.mod").is_file():
        patch_qrysm_replace()
    rewrite_known_files()
    if changed:
        print("REBUILD=yes")
    else:
        print("REBUILD=no")
    print("Address label is JAN. The 20-byte account id is unchanged.")
    print("Unit name is JANUS. One JANUS is still 10^18 base units.")


if __name__ == "__main__":
    main()
