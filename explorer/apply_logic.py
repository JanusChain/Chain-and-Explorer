"""Validator application checks. No keys, no network, no passwords."""

from __future__ import annotations

FORK_VERSION = "0x10000038"
STAKE_GWEI = "40000000000000"
PUBKEY_BYTES = 2592
SIGNATURE_BYTES = 4627
ROOT_BYTES = 32
DEPOSIT_SELECTOR = bytes.fromhex("22895118")
NOTE_LIMIT = 400


def hex_bytes(value: object, size: int) -> bytes | None:
    if not isinstance(value, str):
        return None
    text = value.strip().lower()
    if text.startswith("0x"):
        text = text[2:]
    if len(text) != size * 2 or any(char not in "0123456789abcdef" for char in text):
        return None
    return bytes.fromhex(text)


def _abi_bytes(data: bytes) -> bytes:
    pad = (32 - (len(data) % 32)) % 32
    return len(data).to_bytes(32, "big") + data + bytes(pad)


def encode_deposit(pubkey: bytes, credentials: bytes, signature: bytes, root: bytes) -> str:
    if len(root) != 32:
        raise ValueError("The deposit root is 32 bytes.")
    parts = (_abi_bytes(pubkey), _abi_bytes(credentials), _abi_bytes(signature))
    head = 32 * 4
    offsets = []
    cursor = head
    for part in parts:
        offsets.append(cursor)
        cursor += len(part)
    encoded = b"".join(offset.to_bytes(32, "big") for offset in offsets) + root + b"".join(parts)
    return "0x" + (DEPOSIT_SELECTOR + encoded).hex()


def parse_deposit(payload: object) -> dict | str:
    if not isinstance(payload, dict):
        return "The deposit file has to be the public JSON from the key tool."
    fork = str(payload.get("forkVersion") or payload.get("fork_version") or "").strip().lower()
    if fork != FORK_VERSION:
        return "The deposit file is not for fork version 0x10000038."
    pubkey = hex_bytes(payload.get("pubkey"), PUBKEY_BYTES)
    signature = hex_bytes(payload.get("signature"), SIGNATURE_BYTES)
    credentials = hex_bytes(payload.get("withdrawalCredentials") or payload.get("withdrawal_credentials"), ROOT_BYTES)
    root = hex_bytes(payload.get("depositDataRoot") or payload.get("deposit_data_root"), ROOT_BYTES)
    amount = str(payload.get("amountGwei") or payload.get("amount") or "").strip()
    if pubkey is None:
        return "The public key in that file is not 2,592 bytes."
    if signature is None:
        return "The deposit signature in that file is not 4,627 bytes."
    if credentials is None:
        return "The withdrawal credentials in that file are not 32 bytes."
    if root is None:
        return "The deposit root in that file is not 32 bytes."
    if amount != STAKE_GWEI:
        return "The deposit amount has to be 40,000 JANUS."
    return {
        "pubkey": pubkey.hex(),
        "signature": signature.hex(),
        "withdrawal": "0x" + credentials.hex(),
        "deposit_root": "0x" + root.hex(),
        "fork_version": FORK_VERSION,
        "calldata": encode_deposit(pubkey, credentials, signature, root),
    }


def clean_note(value: object) -> str | None:
    if value is None:
        return ""
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    if len(text) > NOTE_LIMIT:
        return None
    return text


def clean_runner(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    if not text or len(text) > 80:
        return None
    return text
