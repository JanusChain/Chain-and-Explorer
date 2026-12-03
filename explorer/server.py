#!/usr/bin/env python3
"""Local explorer for the Janus testnet.

Reads the node on this machine and shows blocks, accounts, and validators.
Accounts are 20 bytes, shown as JAN plus 40 hex characters. Amounts are
JANUS, with 18 decimals. This process listens on 127.0.0.1 only.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import desk
import janus_admin

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
EXPECTED_CHAIN_ID = 36530
SLOT_SECONDS = 10
SLOTS_PER_EPOCH = 8
WEI = 10**18
GWEI = 10**9
ML_DSA_PUBLIC_BYTES = 2592
ML_DSA_SIGNATURE_BYTES = 4627
FAR_FUTURE_EPOCH = 10**15

RPC_URL = "http://127.0.0.1:8545"
BEACON_URL = "http://127.0.0.1:3500"
BIND_HOST = "127.0.0.1"
BIND_PORT = 8787
DEMO = False

HEAD_PATHS = (
    "/qrl/v1alpha1/beacon/chainhead",
    "/eth/v1alpha1/beacon/chainhead",
)
VALIDATOR_PATHS = (
    "/qrl/v1alpha1/validators",
    "/eth/v1alpha1/validators",
    "/eth/v1/beacon/states/head/validators",
    "/qrl/v1/beacon/states/head/validators",
)

_db_lock = threading.Lock()
_beacon_lock = threading.Lock()
_stop = threading.Event()
_conn: sqlite3.Connection | None = None
_sync_thread: threading.Thread | None = None
_last_error = ""
_beacon_cache: dict = {"at": 0.0, "data": None}
_address_prefix = "JAN"
_demo_tmp: tempfile.TemporaryDirectory | None = None


class NodeError(Exception):
    pass


class RpcError(NodeError):
    pass


def format_coin(wei: int) -> str:
    sign = "-" if wei < 0 else ""
    whole, frac = divmod(abs(wei), WEI)
    if frac == 0:
        return f"{sign}{whole:,} JANUS"
    trimmed = f"{frac:018d}".rstrip("0")
    return f"{sign}{whole:,}.{trimmed} JANUS"


def format_gwei(wei: int) -> str:
    whole, frac = divmod(abs(wei), GWEI)
    sign = "-" if wei < 0 else ""
    if frac == 0:
        return f"{sign}{whole:,} gwei"
    trimmed = f"{frac:09d}".rstrip("0")
    return f"{sign}{whole:,}.{trimmed} gwei"


def hex_int(value, default: int = 0) -> int:
    if value is None or value == "" or value == "0x":
        return default
    if isinstance(value, int):
        return value
    return int(str(value), 16)


def norm_hash(value: str | None) -> str:
    if not value:
        return ""
    body = value.strip().lower()
    if body.startswith("0x"):
        body = body[2:]
    if len(body) != 64 or any(c not in "0123456789abcdef" for c in body):
        return ""
    return "0x" + body


def parse_hash(raw: str) -> str:
    return norm_hash(raw.strip())


def _hex_body(token: str) -> str | None:
    lower = token.lower()
    if lower.startswith("jan") or lower.startswith("kal"):
        body = token[3:]
    elif token[:1] in ("Q", "q"):
        body = token[1:]
    elif lower.startswith("0x"):
        body = token[2:]
    else:
        return None
    if not body or any(c not in "0123456789abcdefABCDEF" for c in body):
        return None
    return body


def parse_address(raw: str | None) -> dict | None:
    if not raw:
        return None
    body = _hex_body(raw.strip())
    if body is None or len(body) != 40:
        return None
    return {
        "body": body.lower(),
        "display": "JAN" + body,
        "forms": [f"JAN{body}", f"KAL{body}", f"Q{body}", f"0x{body}"],
    }


def long_address(raw: str) -> bool:
    body = _hex_body(raw.strip())
    return body is not None and len(body) == 128


def display_address(raw: str | None) -> str | None:
    parsed = parse_address(raw)
    if parsed:
        return parsed["display"]
    return None


def fee_recipient(block: dict) -> str | None:
    for key in ("miner", "author", "feeRecipient"):
        shown = display_address(block.get(key))
        if shown:
            return shown
    return None


def tx_to(tx: dict) -> str | None:
    return display_address(tx.get("to"))


def tx_from(tx: dict) -> str | None:
    return display_address(tx.get("from"))


def byte_len(value: str | None) -> int:
    if not value or value == "0x":
        return 0
    body = value[2:] if value.startswith(("0x", "0X")) else value
    return len(body) // 2


def signature_note(length: int) -> str | None:
    if length == ML_DSA_SIGNATURE_BYTES:
        return "This signature is 4,627 bytes, the ML-DSA-87 signature size."
    if length == 0:
        return None
    return (
        f"This signature is {length:,} bytes. "
        "An ML-DSA-87 signature is 4,627 bytes. "
        "Length is a clue, not a proof of which lock was used."
    )


def pubkey_note(length: int) -> str | None:
    if length == ML_DSA_PUBLIC_BYTES:
        return "This public key is 2,592 bytes, the ML-DSA-87 public key size."
    if length == 0:
        return None
    return f"This public key is {length:,} bytes."


def validator_status(activation: str, exit_epoch: str, slashed: bool, current: int) -> str:
    if slashed:
        return "slashed"
    try:
        act = int(activation)
        exited = int(exit_epoch)
    except (TypeError, ValueError):
        return "unknown"
    if act > current:
        return "pending"
    if exited <= current:
        return "exited"
    return "active"


def decode_key(value: str) -> bytes:
    if not value:
        return b""
    if value.startswith(("0x", "0X")):
        try:
            return bytes.fromhex(value[2:])
        except ValueError:
            return b""
    try:
        return base64.b64decode(value, validate=False)
    except (ValueError, TypeError):
        return b""


def clock(unix: int) -> str:
    return time.strftime("%d %b %Y, %H:%M UTC", time.gmtime(unix))


def rpc(method: str, params: list) -> object:
    payload = json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    ).encode()
    request = urllib.request.Request(
        RPC_URL,
        data=payload,
        headers={"content-type": "application/json", "accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            body = json.loads(response.read().decode())
    except urllib.error.HTTPError as exc:
        raise NodeError(f"HTTP {exc.code}") from exc
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise NodeError(str(exc)) from exc
    if isinstance(body, dict) and body.get("error"):
        message = body["error"].get("message", "RPC error")
        raise RpcError(message)
    if not isinstance(body, dict):
        raise NodeError("The node returned something that was not JSON-RPC.")
    return body.get("result")


def node_down_message(exc: Exception) -> str:
    text = str(exc).lower()
    if "refused" in text or "10061" in text:
        return (
            f"Nothing is listening at {RPC_URL}. "
            "The chain answers on the machine that runs the node, and only there."
        )
    if "timed out" in text:
        return f"The node at {RPC_URL} did not answer in time."
    return f"Could not read the node at {RPC_URL}."


def call_quiet(method: str, params: list, default=None):
    try:
        return rpc(method, params)
    except NodeError:
        return default


def ordered_forms(forms: list[str]) -> list[str]:
    prefer = _address_prefix
    ranked = []
    for form in forms:
        if form.startswith(prefer):
            ranked.insert(0, form)
        else:
            ranked.append(form)
    return ranked


def remember_form(form: str) -> None:
    global _address_prefix
    if form.startswith("JAN"):
        _address_prefix = "JAN"
    elif form.startswith("JAN"):
        _address_prefix = "KAL"
    elif form.startswith(("Q", "q")):
        _address_prefix = "Q"
    elif form.startswith(("0x", "0X")):
        _address_prefix = "0x"


def rpc_address(method: str, address: dict, extra: list) -> object:
    last: Exception | None = None
    for form in ordered_forms(address["forms"]):
        try:
            result = rpc(method, [form, *extra])
        except RpcError as exc:
            last = exc
            continue
        remember_form(form)
        return result
    if last:
        raise last
    raise NodeError("The node rejected that address.")


def chain_id() -> int:
    result = call_quiet("qrl_chainId", [])
    if result is None:
        result = rpc("net_version", [])
        return int(result)
    return hex_int(result)


def head_number() -> int:
    return hex_int(rpc("qrl_blockNumber", []))


def block_by_number(number: int) -> dict | None:
    result = rpc("qrl_getBlockByNumber", [hex(number), True])
    return result if isinstance(result, dict) else None


def block_by_hash(block_hash: str) -> dict | None:
    result = rpc("qrl_getBlockByHash", [block_hash, True])
    return result if isinstance(result, dict) else None


def transaction_by_hash(tx_hash: str) -> dict | None:
    result = rpc("qrl_getTransactionByHash", [tx_hash])
    return result if isinstance(result, dict) else None


def receipt_by_hash(tx_hash: str) -> dict | None:
    result = call_quiet("qrl_getTransactionReceipt", [tx_hash])
    return result if isinstance(result, dict) else None


def db() -> sqlite3.Connection:
    if _conn is None:
        raise RuntimeError("index is not open")
    return _conn


def close_db() -> None:
    global _conn
    if _conn is not None:
        _conn.close()
        _conn = None


def open_db(path: Path) -> None:
    global _conn
    path.parent.mkdir(parents=True, exist_ok=True)
    _conn = sqlite3.connect(path, check_same_thread=False)
    _conn.execute("PRAGMA journal_mode=WAL")
    _conn.execute("PRAGMA busy_timeout=4000")
    _conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS blocks (
          num INTEGER PRIMARY KEY,
          hash TEXT NOT NULL UNIQUE,
          parent TEXT NOT NULL,
          ts INTEGER NOT NULL,
          fee TEXT,
          gas_used INTEGER NOT NULL,
          gas_limit INTEGER NOT NULL,
          base_fee TEXT NOT NULL,
          tx_count INTEGER NOT NULL,
          raw TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS txs (
          hash TEXT PRIMARY KEY,
          block_num INTEGER NOT NULL,
          tx_index INTEGER NOT NULL,
          sender_body TEXT,
          sender_display TEXT,
          recipient_body TEXT,
          recipient_display TEXT,
          value TEXT NOT NULL,
          raw TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS txs_sender ON txs(sender_body);
        CREATE INDEX IF NOT EXISTS txs_recipient ON txs(recipient_body);
        CREATE TABLE IF NOT EXISTS meta (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL
        );
        """
        + desk.tables_sql()
        + janus_admin.gate_sql()
    )
    _conn.commit()


def indexed_height() -> int:
    with _db_lock:
        row = db().execute("SELECT MAX(num) FROM blocks").fetchone()
    if not row or row[0] is None:
        return -1
    return int(row[0])


def set_error(message: str) -> None:
    global _last_error
    _last_error = message


def apply_block(block: dict) -> str:
    number = hex_int(block.get("number"), -1)
    block_hash = norm_hash(block.get("hash"))
    parent = norm_hash(block.get("parentHash"))
    if number < 0 or not block_hash:
        raise ValueError("block is missing a number or a hash")
    transactions = block.get("transactions") or []
    if transactions and isinstance(transactions[0], str):
        raise ValueError("block did not include full transactions")
    with _db_lock:
        connection = db()
        if number > 0:
            previous = connection.execute(
                "SELECT hash FROM blocks WHERE num=?", (number - 1,)
            ).fetchone()
            if previous is None:
                return "gap"
            if previous[0] != parent:
                connection.execute("DELETE FROM txs WHERE block_num>=?", (number - 1,))
                connection.execute("DELETE FROM blocks WHERE num>=?", (number - 1,))
                connection.commit()
                return "reorg"
        elif connection.execute(
            "SELECT hash FROM blocks WHERE num=0"
        ).fetchone() not in (None, (block_hash,)):
            connection.execute("DELETE FROM txs")
            connection.execute("DELETE FROM blocks")
        connection.execute("DELETE FROM txs WHERE block_num=?", (number,))
        connection.execute("DELETE FROM blocks WHERE num=?", (number,))
        base_fee = str(hex_int(block.get("baseFeePerGas")))
        connection.execute(
            """
            INSERT INTO blocks
              (num, hash, parent, ts, fee, gas_used, gas_limit, base_fee, tx_count, raw)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                number,
                block_hash,
                parent,
                hex_int(block.get("timestamp")),
                fee_recipient(block),
                hex_int(block.get("gasUsed")),
                hex_int(block.get("gasLimit")),
                base_fee,
                len(transactions),
                json.dumps(block),
            ),
        )
        for index, tx in enumerate(transactions):
            if not isinstance(tx, dict):
                continue
            sender = parse_address(tx.get("from"))
            recipient = parse_address(tx.get("to"))
            tx_hash = norm_hash(tx.get("hash"))
            if not tx_hash:
                continue
            connection.execute(
                """
                INSERT INTO txs
                  (hash, block_num, tx_index, sender_body, sender_display,
                   recipient_body, recipient_display, value, raw)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tx_hash,
                    number,
                    hex_int(tx.get("transactionIndex"), index),
                    sender["body"] if sender else None,
                    sender["display"] if sender else None,
                    recipient["body"] if recipient else None,
                    recipient["display"] if recipient else None,
                    str(hex_int(tx.get("value"))),
                    json.dumps(tx),
                ),
            )
        connection.commit()
    return "ok"


def sync_loop() -> None:
    reorgs = 0
    while not _stop.is_set():
        try:
            head = head_number()
        except NodeError as exc:
            set_error(node_down_message(exc))
            if _stop.wait(4):
                return
            continue
        if reorgs > 8:
            set_error("The index disagreed with the node. Waiting, then reading again.")
            reorgs = 0
            if _stop.wait(4):
                return
            continue
        set_error("")
        height = indexed_height()
        made = 0
        stalled = False
        while height < head and made < 30 and not _stop.is_set():
            nxt = height + 1
            try:
                block = block_by_number(nxt)
            except NodeError as exc:
                set_error(node_down_message(exc))
                stalled = True
                break
            if not isinstance(block, dict):
                set_error(f"The node has no block {nxt}.")
                stalled = True
                break
            try:
                outcome = apply_block(block)
            except (ValueError, sqlite3.Error) as exc:
                set_error(f"Could not store block {nxt}. {exc}")
                stalled = True
                break
            if outcome == "reorg":
                reorgs += 1
                height = indexed_height()
                if reorgs > 8:
                    stalled = True
                    break
                continue
            if outcome == "gap":
                set_error(f"Missing the block before {nxt}.")
                stalled = True
                break
            reorgs = 0
            height = nxt
            made += 1
        if stalled or height >= head:
            if _stop.wait(4):
                return


def block_row(number: int | None = None, block_hash: str | None = None):
    with _db_lock:
        if number is not None:
            return db().execute("SELECT raw FROM blocks WHERE num=?", (number,)).fetchone()
        return db().execute("SELECT raw FROM blocks WHERE hash=?", (block_hash,)).fetchone()


def shape_block(block: dict, head: int | None) -> dict:
    number = hex_int(block.get("number"), -1)
    gas_used = hex_int(block.get("gasUsed"))
    base = hex_int(block.get("baseFeePerGas"))
    burned = gas_used * base
    txs = []
    for tx in block.get("transactions") or []:
        if not isinstance(tx, dict):
            continue
        txs.append(
            {
                "hash": norm_hash(tx.get("hash")),
                "index": hex_int(tx.get("transactionIndex")),
                "from": tx_from(tx),
                "to": tx_to(tx),
                "value": format_coin(hex_int(tx.get("value"))),
                "creates": tx.get("to") in (None, "", "0x"),
            }
        )
    stamp = hex_int(block.get("timestamp"))
    return {
        "number": number,
        "hash": norm_hash(block.get("hash")),
        "parentHash": norm_hash(block.get("parentHash")),
        "parentNumber": number - 1 if number > 0 else None,
        "nextNumber": number + 1 if head is not None and number < head else None,
        "timestamp": stamp,
        "time": clock(stamp) if stamp else "",
        "feeRecipient": fee_recipient(block),
        "gasUsed": gas_used,
        "gasLimit": hex_int(block.get("gasLimit")),
        "baseFee": format_gwei(base),
        "burned": format_coin(burned),
        "txCount": len(txs),
        "transactions": txs,
        "size": hex_int(block.get("size")),
        "stateRoot": norm_hash(block.get("stateRoot")),
    }


def load_block(ident: str) -> dict | None:
    ident = ident.strip()
    number = None
    block_hash = ""
    if ident.isdigit():
        number = int(ident)
        row = block_row(number=number)
    else:
        block_hash = parse_hash(ident)
        if not block_hash:
            return None
        row = block_row(block_hash=block_hash)
    head = None
    try:
        head = head_number()
    except NodeError:
        head = indexed_height()
    if row:
        return shape_block(json.loads(row[0]), head if head is not None and head >= 0 else None)
    try:
        live = block_by_number(number) if number is not None else block_by_hash(block_hash)
    except NodeError as exc:
        raise NodeError(node_down_message(exc)) from exc
    if not isinstance(live, dict):
        return None
    return shape_block(live, head)


def list_blocks(limit: int, before: int | None) -> list[dict]:
    limit = min(max(limit, 1), 50)
    query = """
        SELECT num, hash, ts, fee, gas_used, base_fee, tx_count
        FROM blocks
        WHERE (? IS NULL OR num < ?)
        ORDER BY num DESC
        LIMIT ?
    """
    with _db_lock:
        rows = db().execute(query, (before, before, limit)).fetchall()
    found = []
    for num, block_hash, stamp, fee, gas_used, base_fee, tx_count in rows:
        base = int(base_fee)
        found.append(
            {
                "number": num,
                "hash": block_hash,
                "timestamp": stamp,
                "time": clock(stamp) if stamp else "",
                "feeRecipient": fee,
                "txCount": tx_count,
                "burned": format_coin(int(gas_used) * base),
                "baseFee": format_gwei(base),
            }
        )
    return found


def shape_tx(tx: dict, receipt: dict | None) -> dict:
    value = hex_int(tx.get("value"))
    gas = hex_int(tx.get("gas"))
    gas_price = hex_int(tx.get("gasPrice") or tx.get("maxFeePerGas"))
    sig = tx.get("signature") or ""
    pubkey = tx.get("publicKey") or ""
    sig_len = byte_len(sig)
    key_len = byte_len(pubkey)
    type_raw = str(tx.get("type") or "")
    type_label = {
        "0x0": "Legacy",
        "0x1": "Access list",
        "0x2": "Dynamic fee",
        "0": "Legacy",
        "1": "Access list",
        "2": "Dynamic fee",
    }.get(type_raw, f"Type {type_raw}" if type_raw else "Not given")
    data = tx.get("input") or tx.get("data") or "0x"
    shaped = {
        "hash": norm_hash(tx.get("hash")),
        "blockNumber": hex_int(tx.get("blockNumber"), -1),
        "from": tx_from(tx),
        "to": tx_to(tx),
        "creates": tx.get("to") in (None, "", "0x"),
        "value": format_coin(value),
        "valueWei": str(value),
        "nonce": hex_int(tx.get("nonce")),
        "gas": gas,
        "gasPrice": format_gwei(gas_price) if gas_price else None,
        "maxFee": format_gwei(hex_int(tx.get("maxFeePerGas"))) if tx.get("maxFeePerGas") else None,
        "tip": format_gwei(hex_int(tx.get("maxPriorityFeePerGas")))
        if tx.get("maxPriorityFeePerGas")
        else None,
        "type": type_label,
        "inputBytes": byte_len(data),
        "inputPreview": data if byte_len(data) <= 64 else data[:130] + "…",
        "signatureBytes": sig_len,
        "signatureNote": signature_note(sig_len),
        "publicKeyBytes": key_len,
        "publicKeyNote": pubkey_note(key_len),
        "chainId": hex_int(tx.get("chainId"), -1) if tx.get("chainId") else None,
        "pending": tx.get("blockNumber") in (None, "null"),
    }
    if receipt:
        used = hex_int(receipt.get("gasUsed"))
        effective = hex_int(receipt.get("effectiveGasPrice"))
        status = receipt.get("status")
        logs = []
        for item in (receipt.get("logs") or [])[:20]:
            if not isinstance(item, dict):
                continue
            topics = item.get("topics") or []
            logs.append(
                {
                    "address": display_address(item.get("address")),
                    "topic0": topics[0] if topics else "",
                    "dataBytes": byte_len(item.get("data")),
                }
            )
        shaped["receipt"] = {
            "status": "succeeded" if status in ("0x1", "0x01", 1) else "reverted",
            "gasUsed": used,
            "effectiveGasPrice": format_gwei(effective) if effective else None,
            "burned": format_coin(used * effective) if effective else None,
            "contractAddress": display_address(receipt.get("contractAddress")),
            "logs": logs,
        }
    else:
        shaped["receipt"] = None
    return shaped


def load_tx(tx_hash: str) -> dict | None:
    tx_hash = parse_hash(tx_hash)
    if not tx_hash:
        return None
    raw = None
    with _db_lock:
        row = db().execute("SELECT raw FROM txs WHERE hash=?", (tx_hash,)).fetchone()
    if row:
        raw = json.loads(row[0])
    else:
        try:
            raw = transaction_by_hash(tx_hash)
        except NodeError as exc:
            raise NodeError(node_down_message(exc)) from exc
    if not isinstance(raw, dict):
        return None
    try:
        receipt = receipt_by_hash(tx_hash)
    except NodeError:
        receipt = None
    return shape_tx(raw, receipt)


def address_history(body: str) -> list[dict]:
    with _db_lock:
        rows = db().execute(
            """
            SELECT hash, block_num, tx_index, sender_display, recipient_display, value
            FROM txs
            WHERE sender_body=? OR recipient_body=?
            ORDER BY block_num DESC, tx_index DESC
            LIMIT 40
            """,
            (body, body),
        ).fetchall()
    found = []
    for tx_hash, block_num, tx_index, sender, recipient, value in rows:
        found.append(
            {
                "hash": tx_hash,
                "blockNumber": block_num,
                "index": tx_index,
                "from": sender,
                "to": recipient,
                "value": format_coin(int(value)),
            }
        )
    return found


def load_address(raw: str) -> dict | None:
    parsed = parse_address(raw)
    if not parsed:
        return None
    try:
        balance = rpc_address("qrl_getBalance", parsed, ["latest"])
        nonce = rpc_address("qrl_getTransactionCount", parsed, ["latest"])
        code = rpc_address("qrl_getCode", parsed, ["latest"])
    except NodeError as exc:
        raise NodeError(node_down_message(exc)) from exc
    code_bytes = byte_len(code if isinstance(code, str) else "0x")
    return {
        "address": parsed["display"],
        "balance": format_coin(hex_int(balance)),
        "nonce": hex_int(nonce),
        "codeBytes": code_bytes,
        "transactions": address_history(parsed["body"]),
        "indexedThrough": indexed_height(),
    }


def http_json(url: str):
    request = urllib.request.Request(url, headers={"accept": "application/json"})
    with urllib.request.urlopen(request, timeout=2.5) as response:
        return json.loads(response.read().decode())


def normalize_head(payload: dict) -> dict | None:
    if "headSlot" in payload:
        return {
            "headSlot": payload.get("headSlot") or "",
            "headEpoch": payload.get("headEpoch") or "",
            "finalizedSlot": payload.get("finalizedSlot") or "",
            "finalizedEpoch": payload.get("finalizedEpoch") or "",
            "optimistic": bool(payload.get("optimisticStatus")),
        }
    data = payload.get("data") if isinstance(payload.get("data"), dict) else None
    header = (data or {}).get("header") if data else None
    message = (header or {}).get("message") if isinstance(header, dict) else None
    if isinstance(message, dict) and "slot" in message:
        return {
            "headSlot": str(message.get("slot") or ""),
            "headEpoch": str(int(message["slot"]) // SLOTS_PER_EPOCH) if str(message.get("slot") or "").isdigit() else "",
            "finalizedSlot": "",
            "finalizedEpoch": "",
            "optimistic": bool((data or {}).get("execution_optimistic")),
        }
    return None


def normalize_validators(payload: dict, current_epoch: int) -> tuple[list[dict], str]:
    items = payload.get("validatorList")
    if items is None and isinstance(payload.get("data"), list):
        items = payload["data"]
    found = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        details = item.get("validator") if isinstance(item.get("validator"), dict) else {}
        pubkey = details.get("publicKey") or details.get("pubkey") or ""
        raw = decode_key(str(pubkey))
        balance = (
            details.get("effectiveBalance")
            or details.get("effective_balance")
            or item.get("balance")
            or "0"
        )
        activation = str(
            details.get("activationEpoch")
            or details.get("activation_epoch")
            or "0"
        )
        exit_epoch = str(details.get("exitEpoch") or details.get("exit_epoch") or "0")
        slashed = bool(details.get("slashed"))
        try:
            exit_shown = "—" if int(exit_epoch) > FAR_FUTURE_EPOCH else exit_epoch
        except ValueError:
            exit_shown = exit_epoch
        try:
            stake = format_coin(int(balance) * GWEI)
        except ValueError:
            stake = balance
        found.append(
            {
                "index": str(item.get("index") or ""),
                "status": validator_status(activation, exit_epoch, slashed, current_epoch),
                "stake": stake,
                "publicKeyBytes": len(raw),
                "publicKeyPrefix": raw[:8].hex() if raw else "",
                "publicKeyNote": pubkey_note(len(raw)),
                "slashed": slashed,
                "activationEpoch": activation,
                "exitEpoch": exit_shown,
            }
        )
    token = str(payload.get("nextPageToken") or "")
    return found, token


def read_beacon() -> dict:
    head = None
    used = None
    last = "The beacon HTTP gateway did not answer."
    for path in HEAD_PATHS:
        try:
            payload = http_json(BEACON_URL.rstrip("/") + path)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            last = str(exc)
            continue
        if isinstance(payload, dict):
            head = normalize_head(payload)
            if head:
                used = path
                break
    if head is None:
        return {
            "available": False,
            "head": None,
            "validators": [],
            "error": (
                f"The beacon HTTP gateway did not answer at {BEACON_URL}. "
                "Blocks from the execution node are unaffected. "
                "Leave that gateway on localhost. Do not publish it."
            ),
            "detail": last,
        }
    current = int(head["headEpoch"]) if str(head.get("headEpoch") or "").isdigit() else 0
    validators: list[dict] = []
    error = None
    for path in VALIDATOR_PATHS:
        token = ""
        pages = 0
        collected: list[dict] = []
        try:
            while pages < 100:
                url = BEACON_URL.rstrip("/") + path
                if token:
                    url += ("&" if "?" in url else "?") + "page_token=" + urllib.parse.quote(token)
                payload = http_json(url)
                if not isinstance(payload, dict):
                    break
                batch, token = normalize_validators(payload, current)
                if pages == 0 and not batch and "validatorList" not in payload and "data" not in payload:
                    break
                collected.extend(batch)
                pages += 1
                if not token:
                    break
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            continue
        if collected or pages:
            validators = collected
            used = path
            break
    else:
        error = "The beacon answered with a head, but not with a validator list."
    return {"available": True, "head": head, "validators": validators, "error": error, "path": used}


def beacon_snapshot() -> dict:
    now = time.time()
    with _beacon_lock:
        cached = _beacon_cache["data"]
        if cached is not None and now - _beacon_cache["at"] < 8:
            return cached
    fresh = read_beacon()
    with _beacon_lock:
        _beacon_cache["at"] = time.time()
        _beacon_cache["data"] = fresh
    return fresh


def api_status() -> dict:
    try:
        head = head_number()
        current = chain_id()
    except NodeError as exc:
        return {"ok": False, "demo": DEMO, "error": node_down_message(exc)}
    indexed = indexed_height()
    peers = hex_int(call_quiet("net_peerCount", [], "0x0"))
    gas = call_quiet("qrl_gasPrice", [])
    latest = None
    if indexed >= 0:
        with _db_lock:
            row = db().execute(
                "SELECT base_fee, ts FROM blocks WHERE num=?", (indexed,)
            ).fetchone()
        if row:
            latest = {"baseFee": format_gwei(int(row[0])), "timestamp": row[1]}
    beacon = beacon_snapshot()
    note = ""
    head_slot = (beacon.get("head") or {}).get("headSlot") if beacon.get("available") else None
    if head_slot and str(head_slot).isdigit() and int(head_slot) - head > 2:
        note = (
            "The beacon slot is ahead of the latest execution block. "
            "A missed turn leaves an empty slot, and that slot has no block."
        )
    chain_note = ""
    if current != EXPECTED_CHAIN_ID:
        chain_note = (
            f"This node says chain {current}. This explorer is for chain {EXPECTED_CHAIN_ID}."
        )
    lag = ""
    if indexed < head:
        lag = f"Indexed through block {max(indexed, 0):,}. The node head is {head:,}."
    return {
        "ok": True,
        "demo": DEMO,
        "head": head,
        "chainId": current,
        "expectedChainId": EXPECTED_CHAIN_ID,
        "chainNote": chain_note,
        "indexed": indexed,
        "lag": lag,
        "peers": peers,
        "gasPrice": format_gwei(hex_int(gas)) if gas else None,
        "baseFee": None if latest is None else latest["baseFee"],
        "latestTime": None if latest is None else latest["timestamp"],
        "beacon": beacon.get("head"),
        "beaconAvailable": bool(beacon.get("available")),
        "beaconError": beacon.get("error"),
        "rhythmNote": note,
        "lastError": _last_error,
        "slotSeconds": SLOT_SECONDS,
        "slotsPerEpoch": SLOTS_PER_EPOCH,
    }


def api_search(query: str) -> dict:
    text = query.strip()
    if not text:
        return {"ok": False, "error": "Type a block number, a hash, or a JAN address."}
    if text.isdigit():
        return {"ok": True, "href": f"/block?id={int(text)}"}
    if long_address(text):
        return {
            "ok": False,
            "error": (
                "That address is 64 bytes. Janus accounts are 20 bytes: "
                "JAN, then 40 hex characters."
            ),
        }
    parsed = parse_address(text)
    if parsed:
        return {
            "ok": True,
            "href": "/address?a=" + urllib.parse.quote(parsed["display"]),
        }
    found_hash = parse_hash(text)
    if not found_hash:
        return {
            "ok": False,
            "error": "I can't tell what that is. Try a block number, a 0x hash, or a JAN address.",
        }
    with _db_lock:
        block = db().execute("SELECT num FROM blocks WHERE hash=?", (found_hash,)).fetchone()
        tx = db().execute("SELECT hash FROM txs WHERE hash=?", (found_hash,)).fetchone()
    if block:
        return {"ok": True, "href": f"/block?id={block[0]}"}
    if tx:
        return {"ok": True, "href": "/tx?hash=" + found_hash}
    try:
        live_block = block_by_hash(found_hash)
        if isinstance(live_block, dict):
            return {"ok": True, "href": f"/block?id={hex_int(live_block.get('number'))}"}
        live_tx = transaction_by_hash(found_hash)
    except NodeError as exc:
        return {"ok": False, "error": node_down_message(exc)}
    if isinstance(live_tx, dict):
        return {"ok": True, "href": "/tx?hash=" + found_hash}
    return {"ok": False, "error": "No block or transaction with that hash."}


def json_bytes(payload: dict, status: int = 200) -> tuple[int, bytes]:
    return status, json.dumps(payload).encode()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("explorer %s\n" % (fmt % args))

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith("/api/"):
            self.serve_api(parsed)
            return
        self.serve_static(parsed.path, parsed.query)

    def serve_api(self, parsed: urllib.parse.ParseResult) -> None:
        query = urllib.parse.parse_qs(parsed.query)
        first = lambda key, default="": (query.get(key) or [default])[0]
        try:
            if parsed.path == "/api/status":
                status, body = json_bytes(api_status())
            elif parsed.path == "/api/blocks":
                before = first("before")
                status, body = json_bytes(
                    {
                        "ok": True,
                        "blocks": list_blocks(
                            int(first("limit", "20") or "20"),
                            int(before) if before.isdigit() else None,
                        ),
                    }
                )
            elif parsed.path == "/api/block":
                found = load_block(first("id"))
                status, body = json_bytes(
                    {"ok": False, "error": "No block with that id."}
                    if found is None
                    else {"ok": True, "block": found}
                )
            elif parsed.path == "/api/tx":
                found = load_tx(first("hash"))
                status, body = json_bytes(
                    {"ok": False, "error": "No transaction with that hash."}
                    if found is None
                    else {"ok": True, "tx": found}
                )
            elif parsed.path == "/api/address":
                if long_address(first("a")):
                    status, body = json_bytes(
                        {
                            "ok": False,
                            "error": (
                                "That address is 64 bytes. Janus accounts are 20 bytes: "
                                "JAN, then 40 hex characters."
                            ),
                        }
                    )
                else:
                    found = load_address(first("a"))
                    status, body = json_bytes(
                        {"ok": False, "error": "That is not a Janus address."}
                        if found is None
                        else {"ok": True, "account": found}
                    )
            elif parsed.path == "/api/search":
                status, body = json_bytes(api_search(first("q")))
            elif parsed.path == "/api/validators":
                snap = beacon_snapshot()
                status, body = json_bytes({"ok": True, "demo": DEMO, **snap})
            elif parsed.path == "/api/holders":
                raw_page = first("page", "1")
                status, body = json_bytes(desk.api_holders(int(raw_page) if raw_page.isdigit() else 1))
            elif parsed.path == "/api/ergon/stats":
                status, body = json_bytes(desk.ergon_stats())
            elif parsed.path == "/api/ergon":
                payments = desk.list_ergon(first("a"))
                status, body = json_bytes(
                    {"ok": False, "error": "That is not a Janus address."}
                    if payments is None
                    else {"ok": True, "payments": payments}
                )
            elif parsed.path == "/api/faucet":
                status, body = json_bytes(desk.faucet_status())
            elif parsed.path == "/api/application":
                status, body = json_bytes(desk.application_for(first("address")))
            elif parsed.path == "/api/admin/nonce":
                status, body = json_bytes(janus_admin.issue_nonce())
            elif parsed.path == "/api/admin/applications":
                if not janus_admin.session_ok(janus_admin.cookie_token(self.headers.get("cookie"))):
                    status, body = json_bytes({"ok": False, "error": "Sign in again."}, 401)
                else:
                    status, body = json_bytes(janus_admin.list_applications(db, _db_lock))
            elif parsed.path == "/api/admin/gate":
                if not janus_admin.session_ok(janus_admin.cookie_token(self.headers.get("cookie"))):
                    status, body = json_bytes({"ok": False, "error": "Sign in again."}, 401)
                else:
                    state = janus_admin.gate_state(db, _db_lock)
                    status, body = json_bytes({"ok": True, **state})
            else:
                status, body = json_bytes({"ok": False, "error": "Unknown request."}, 404)
        except NodeError as exc:
            message = str(exc)
            if "127.0.0.1" not in message and "localhost" not in message:
                message = node_down_message(exc)
            status, body = json_bytes({"ok": False, "error": message})
        except (ValueError, sqlite3.Error) as exc:
            status, body = json_bytes({"ok": False, "error": f"Could not read that. {exc}"}, 400)
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        try:
            length = int(self.headers.get("content-length") or "0")
        except ValueError:
            length = -1
        extra_cookie = None
        if length < 0 or length > 200_000:
            status, payload = 400, {"ok": False, "error": "That request is too large."}
        else:
            raw = self.rfile.read(length) if length else b""
            status, payload, extra_cookie = self.admin_post(parsed.path, raw)
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        if extra_cookie:
            self.send_header("set-cookie", extra_cookie)
        self.end_headers()
        self.wfile.write(body)

    def admin_post(self, path: str, raw: bytes) -> tuple[int, dict, str | None]:
        if path == "/api/admin/login":
            incoming = desk.read_json(raw) or {}
            status, payload, token = janus_admin.login(
                incoming.get("address"), incoming.get("signature"), incoming.get("message")
            )
            cookie = None
            if token:
                cookie = f"janus_admin={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={12 * 60 * 60}"
            return status, payload, cookie
        if path == "/api/admin/logout":
            janus_admin.logout(janus_admin.cookie_token(self.headers.get("cookie")))
            return 200, {"ok": True}, "janus_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"
        if path in ("/api/admin/gate", "/api/admin/decision"):
            if not janus_admin.session_ok(janus_admin.cookie_token(self.headers.get("cookie"))):
                return 401, {"ok": False, "error": "Sign in again."}, None
            incoming = desk.read_json(raw) or {}
            if path == "/api/admin/gate":
                status, payload = janus_admin.save_gate(db, _db_lock, incoming.get("closed"), incoming.get("message"))
                return status, payload, None
            status, payload = janus_admin.decide(db, _db_lock, incoming.get("id"), incoming.get("action"))
            return status, payload, None
        closed = janus_admin.gate_state(db, _db_lock)["closed"]
        if closed and path in ("/api/faucet", "/api/apply", "/api/mine/open", "/api/mine/beat"):
            return 200, {"ok": False, "error": "The testnet is closed."}, None
        if closed and path == "/api/rpc":
            incoming = desk.read_json(raw) or {}
            method = incoming.get("method") if isinstance(incoming, dict) else ""
            if method in ("qrl_sendRawTransaction", "qrl_submitWork"):
                return 200, {"ok": False, "error": "The testnet is closed."}, None
        status, payload = desk.handle_post(path, raw)
        return status, payload, None

    def serve_file(self, candidate: Path, kind: str) -> None:
        if not candidate.is_file():
            self.send_error(404)
            return
        data = candidate.read_bytes()
        self.send_response(200)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(data)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def serve_workshop(self, path: str) -> None:
        root = (ROOT / "workshop").resolve()
        rel = path[len("/workshop") :].lstrip("/") or "index.html"
        if "\\" in rel or ".." in rel.split("/"):
            self.send_error(404)
            return
        candidate = (root / rel).resolve()
        if not candidate.is_relative_to(root) or not candidate.is_file():
            self.send_error(404)
            return
        kind = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".mjs": "text/javascript; charset=utf-8",
        }.get(candidate.suffix, "application/octet-stream")
        self.serve_file(candidate, kind)

    def serve_static(self, path: str, query: str = "") -> None:
        redirects = {
            "/index.html": "/",
            "/validators.html": "/validators",
            "/block.html": "/block",
            "/tx.html": "/tx",
            "/address.html": "/address",
            "/holders.html": "/holders",
            "/faucet.html": "/faucet",
            "/apply.html": "/apply",
            "/dashboard.html": "/dashboard",
            "/mine.html": "/mine",
            "/ergon.html": "/ergon",
            "/admin.html": "/admin",
        }
        if path in redirects:
            target = redirects[path]
            if query:
                target += "?" + query
            self.send_response(302)
            self.send_header("location", target)
            self.send_header("content-length", "0")
            self.end_headers()
            return
        pages = {
            "/": "index.html",
            "/validators": "validators.html",
            "/block": "block.html",
            "/tx": "tx.html",
            "/address": "address.html",
            "/holders": "holders.html",
            "/faucet": "faucet.html",
            "/apply": "apply.html",
            "/dashboard": "dashboard.html",
            "/mine": "mine.html",
            "/ergon": "mine.html",
            "/admin": "admin.html",
        }
        closed = janus_admin.gate_state(db, _db_lock)["closed"]
        if closed and path != "/admin" and (path in pages or path == "/workshop" or path.startswith("/workshop/")):
            body = janus_admin.closed_html(janus_admin.gate_state(db, _db_lock)["message"]).encode()
            self.send_response(200)
            self.send_header("content-type", "text/html; charset=utf-8")
            self.send_header("content-length", str(len(body)))
            self.send_header("cache-control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/workshop" or path.startswith("/workshop/"):
            self.serve_workshop(path)
            return
        if path == "/ergon.py":
            self.serve_file(ROOT.parent / "miner" / "ergon.py", "text/x-python; charset=utf-8")
            return
        rel = pages.get(path, "" if path in ("", "/") else path.lstrip("/"))
        if "\\" in rel or ".." in rel.split("/"):
            self.send_error(404)
            return
        candidate = (STATIC / rel).resolve()
        if not candidate.is_relative_to(STATIC.resolve()) or not candidate.is_file():
            self.send_error(404)
            return
        kind = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".svg": "image/svg+xml",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".mjs": "text/javascript; charset=utf-8",
        }.get(candidate.suffix, "application/octet-stream")
        data = candidate.read_bytes()
        self.send_response(200)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(data)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(data)


def serve(port: int) -> ThreadingHTTPServer:
    httpd = ThreadingHTTPServer((BIND_HOST, port), Handler)
    thread = threading.Thread(target=httpd.serve_forever, name="janus-http", daemon=True)
    thread.start()
    return httpd


def boot(demo: bool, port: int, data_path: Path | None = None) -> ThreadingHTTPServer:
    global DEMO, RPC_URL, BEACON_URL
    DEMO = demo
    if demo:
        start_demo()
        data_path = Path(_demo_tmp.name) / "index.sqlite"
    elif data_path is None:
        data_path = ROOT / "data" / "index.sqlite"
    open_db(data_path)
    desk.bind(sys.modules[__name__])
    desk.start()
    global _sync_thread
    _sync_thread = threading.Thread(target=sync_loop, name="janus-sync", daemon=True)
    _sync_thread.start()
    return serve(port)


def start_demo() -> None:
    global RPC_URL, BEACON_URL, _demo_tmp
    chain, receipts, accounts = build_demo()
    rpc_port = _listen(DemoRpc(chain, receipts, accounts)())
    beacon_port = _listen(DemoBeacon(chain)())
    RPC_URL = f"http://127.0.0.1:{rpc_port}"
    BEACON_URL = f"http://127.0.0.1:{beacon_port}"
    _demo_tmp = tempfile.TemporaryDirectory(prefix="janus-explorer-")


def _listen(handler: type) -> int:
    server = ThreadingHTTPServer((BIND_HOST, 0), handler)
    threading.Thread(target=server.serve_forever, name="janus-demo", daemon=True).start()
    return int(server.server_address[1])


def build_demo():
    deployer = "JAN0e6d9E5532b95C98D512f42a559c3872c48A5c68"
    other = "JAN" + ("11" * 20)
    contract = "JAN" + ("aa" * 20)
    parent = "0x" + ("00" * 32)
    blocks = []
    receipts = {}
    for number in range(16):
        txs = []
        if number == 4:
            tx_hash = _demo_hash(f"tx-{number}")
            txs.append(
                {
                    "hash": tx_hash,
                    "blockNumber": hex(number),
                    "transactionIndex": "0x0",
                    "from": deployer,
                    "to": other,
                    "value": hex(15 * 10**17),
                    "nonce": "0x0",
                    "gas": "0x5208",
                    "gasPrice": hex(GWEI),
                    "input": "0x",
                    "type": "0x2",
                    "chainId": hex(EXPECTED_CHAIN_ID),
                    "signature": "0x" + ("ab" * 64),
                    "publicKey": "0x" + ("cd" * 32),
                    "maxFeePerGas": hex(GWEI),
                    "maxPriorityFeePerGas": "0x0",
                }
            )
            receipts[tx_hash] = {
                "status": "0x1",
                "gasUsed": "0x5208",
                "effectiveGasPrice": hex(GWEI),
                "logs": [],
            }
        if number == 7:
            tx_hash = _demo_hash(f"tx-{number}")
            txs.append(
                {
                    "hash": tx_hash,
                    "blockNumber": hex(number),
                    "transactionIndex": "0x0",
                    "from": deployer,
                    "to": None,
                    "value": "0x0",
                    "nonce": "0x1",
                    "gas": "0x30d40",
                    "gasPrice": hex(GWEI),
                    "input": "0x60806040",
                    "type": "0x2",
                    "chainId": hex(EXPECTED_CHAIN_ID),
                    "signature": "0x" + ("11" * 80),
                    "publicKey": "0x" + ("22" * 48),
                }
            )
            receipts[tx_hash] = {
                "status": "0x1",
                "gasUsed": "0x15f90",
                "effectiveGasPrice": hex(GWEI),
                "contractAddress": contract,
                "logs": [
                    {
                        "address": contract,
                        "topics": ["0x" + ("ab" * 32)],
                        "data": "0x" + ("00" * 32),
                    }
                ],
            }
        gas_used = 0
        for tx in txs:
            gas_used += hex_int(receipts[tx["hash"]]["gasUsed"])
        block_hash = _demo_hash(f"block-{number}")
        blocks.append(
            {
                "number": hex(number),
                "hash": block_hash,
                "parentHash": parent,
                "timestamp": hex(1792437789 + number * SLOT_SECONDS),
                "miner": deployer,
                "gasLimit": hex(30_000_000),
                "gasUsed": hex(gas_used),
                "baseFeePerGas": hex(GWEI),
                "transactions": txs,
                "size": hex(900 + number),
                "stateRoot": _demo_hash(f"state-{number}"),
                "extraData": "0x",
            }
        )
        parent = block_hash
    accounts = {
        parse_address(deployer)["body"]: {
            "balance": hex(500_000_000 * WEI),
            "nonce": "0x2",
            "code": "0x",
        },
        parse_address(other)["body"]: {
            "balance": hex(15 * 10**17),
            "nonce": "0x0",
            "code": "0x",
        },
        parse_address(contract)["body"]: {
            "balance": "0x0",
            "nonce": "0x1",
            "code": "0x60016000",
        },
    }
    return blocks, receipts, accounts


def _demo_hash(label: str) -> str:
    return "0x" + hashlib.sha256(label.encode()).hexdigest()


class DemoRpc(BaseHTTPRequestHandler):
    chain: list = []
    receipts: dict = {}
    accounts: dict = {}

    def __init__(self, chain, receipts, accounts):
        self.chain = chain
        self.receipts = receipts
        self.accounts = accounts

    def __call__(self):
        parent = self

        class Bound(BaseHTTPRequestHandler):
            def log_message(self, fmt: str, *args) -> None:
                return

            def do_POST(self) -> None:
                length = int(self.headers.get("content-length") or "0")
                incoming = json.loads(self.rfile.read(length).decode())
                result = parent.answer(incoming.get("method"), incoming.get("params") or [])
                if isinstance(result, RpcError):
                    payload = {
                        "jsonrpc": "2.0",
                        "id": incoming.get("id", 1),
                        "error": {"code": -32601, "message": str(result)},
                    }
                else:
                    payload = {"jsonrpc": "2.0", "id": incoming.get("id", 1), "result": result}
                raw = json.dumps(payload).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        return Bound

    def answer(self, method: str, params: list):
        if method == "qrl_blockNumber":
            return hex(len(self.chain) - 1)
        if method == "qrl_chainId":
            return hex(EXPECTED_CHAIN_ID)
        if method == "net_version":
            return str(EXPECTED_CHAIN_ID)
        if method == "net_peerCount":
            return "0x2"
        if method == "qrl_gasPrice":
            return hex(GWEI)
        if method == "web3_clientVersion":
            return "Janus explorer sample"
        if method in ("qrl_getBlockByNumber", "qrl_getBlockByHash"):
            return self.find_block(params[0] if params else "")
        if method == "qrl_getTransactionByHash":
            return self.find_tx(params[0] if params else "")
        if method == "qrl_getTransactionReceipt":
            tx_hash = norm_hash(params[0] if params else "")
            return self.receipts.get(tx_hash)
        if method in ("qrl_getBalance", "qrl_getTransactionCount", "qrl_getCode"):
            return self.account_field(params, method)
        return RpcError("method not found")

    def find_block(self, ident) -> dict | None:
        if ident in ("latest", "finalized", "safe"):
            return self.chain[-1]
        if isinstance(ident, str) and ident.startswith("0x") and len(ident) < 20:
            number = hex_int(ident)
            return self.chain[number] if 0 <= number < len(self.chain) else None
        found = norm_hash(str(ident))
        for block in self.chain:
            if block["hash"] == found:
                return block
        return None

    def find_tx(self, tx_hash: str) -> dict | None:
        wanted = norm_hash(tx_hash)
        for block in self.chain:
            for tx in block["transactions"]:
                if tx["hash"] == wanted:
                    return tx
        return None

    def account_field(self, params: list, method: str):
        parsed = parse_address(params[0] if params else "")
        if not parsed:
            return RpcError("invalid address")
        account = self.accounts.get(parsed["body"])
        if account is None:
            if method == "qrl_getCode":
                return "0x"
            if method == "qrl_getTransactionCount":
                return "0x0"
            return "0x0"
        if method == "qrl_getBalance":
            return account["balance"]
        if method == "qrl_getTransactionCount":
            return account["nonce"]
        return account["code"]


class DemoBeacon(BaseHTTPRequestHandler):
    def __init__(self, chain):
        self.chain = chain

    def __call__(self):
        chain = self.chain

        class Bound(BaseHTTPRequestHandler):
            def log_message(self, fmt: str, *args) -> None:
                return

            def do_GET(self) -> None:
                path = urllib.parse.urlparse(self.path).path
                if path.endswith("/beacon/chainhead"):
                    payload = {
                        "headSlot": "20",
                        "headEpoch": "2",
                        "finalizedSlot": "8",
                        "finalizedEpoch": "1",
                        "optimisticStatus": False,
                    }
                elif path.endswith("/validators"):
                    payload = {
                        "validatorList": [
                            _demo_validator("0"),
                            _demo_validator("1"),
                        ],
                        "nextPageToken": "",
                        "totalSize": 2,
                    }
                else:
                    self.send_error(404)
                    return
                raw = json.dumps(payload).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        return Bound


def _demo_validator(index: str) -> dict:
    raw = bytes([int(index) + 1]) * ML_DSA_PUBLIC_BYTES
    return {
        "index": index,
        "validator": {
            "publicKey": base64.b64encode(raw).decode(),
            "effectiveBalance": "32000000000",
            "slashed": False,
            "activationEpoch": "0",
            "exitEpoch": "18446744073709551615",
        },
    }


def self_test() -> int:
    problems = []

    def check(condition: bool, message: str) -> None:
        if not condition:
            problems.append(message)

    check(format_coin(15 * 10**17) == "1.5 JANUS", format_coin(15 * 10**17))
    check(format_coin(500_000_000 * WEI) == "500,000,000 JANUS", "supply format")
    check(format_coin(21000 * GWEI) == "0.000021 JANUS", format_coin(21000 * GWEI))
    check(parse_address("Q" + "ab" * 20)["display"] == "JAN" + "ab" * 20, "legacy prefix")
    check(parse_address("0x" + "ab" * 20)["body"] == "ab" * 20, "hex prefix")
    check(long_address("Q" + "ab" * 64), "long address")
    check(parse_address("Q" + "ab" * 64) is None, "long address is not an account")
    banned = ("QRL", "Quanta", "Zond", "qrysm", "go-qrl", "theQRL")
    for path in STATIC.rglob("*"):
        if path.suffix not in {".html", ".js", ".css", ".svg", ".mjs"}:
            continue
        if path.name == "wallet.js":
            continue
        text = path.read_text(encoding="utf-8")
        for word in banned:
            if word in text:
                problems.append(f"{path.name} contains {word}")

    httpd = boot(True, 0)
    port = int(httpd.server_address[1])
    base = f"http://127.0.0.1:{port}"

    def get(path: str) -> dict:
        with urllib.request.urlopen(base + path, timeout=5) as response:
            return json.loads(response.read().decode())

    deadline = time.time() + 20
    status = {}
    while time.time() < deadline:
        status = get("/api/status")
        if status.get("ok") and status.get("indexed", -1) >= 15:
            break
        time.sleep(0.05)
    check(status.get("ok") is True, f"status {status}")
    check(status.get("chainId") == EXPECTED_CHAIN_ID, "chain id")
    check(status.get("demo") is True, "demo flag")
    check(status.get("indexed") == 15, f"indexed {status.get('indexed')}")
    check(status.get("head") == 15, "head")
    check("empty slot" in (status.get("rhythmNote") or ""), status.get("rhythmNote"))
    blocks = get("/api/blocks?limit=20")
    check(blocks["blocks"][0]["number"] == 15, "latest block")
    block = get("/api/block?id=4")["block"]
    check(block["txCount"] == 1, "block 4 txs")
    check(block["burned"] == "0.000021 JANUS", block["burned"])
    check(block["feeRecipient"].startswith("JAN"), "fee recipient")
    tx = get("/api/tx?hash=" + block["transactions"][0]["hash"])["tx"]
    check(tx["value"] == "1.5 JANUS", tx["value"])
    check(tx["receipt"]["status"] == "succeeded", "receipt")
    check("clue" in (tx["signatureNote"] or ""), "signature note")
    other = "JAN" + ("11" * 20)
    account = get("/api/address?a=" + other)["account"]
    check(account["balance"] == "1.5 JANUS", account["balance"])
    check(len(account["transactions"]) == 1, "address history")
    found = get("/api/search?q=4")
    check(found.get("href") == "/block?id=4", found)
    rejected = get("/api/search?q=" + ("Q" + "ab" * 64))
    check(rejected.get("ok") is False and "20 bytes" in rejected.get("error", ""), rejected)
    validators = get("/api/validators")
    check(validators.get("available") is True, validators.get("error"))
    check(len(validators.get("validators") or []) == 2, "validator count")
    check(validators["validators"][0]["publicKeyBytes"] == ML_DSA_PUBLIC_BYTES, "pubkey size")
    check(validators["validators"][0]["stake"] == "32 JANUS", validators["validators"][0]["stake"])
    check(validators["validators"][0]["status"] == "active", "validator status")
    page = urllib.request.urlopen(base + "/", timeout=5)
    check(page.status == 200, "home page")
    for extra in ("/holders", "/faucet", "/apply", "/dashboard", "/mine", "/workshop"):
        opened = urllib.request.urlopen(base + extra, timeout=5)
        check(opened.status == 200, extra)
    holders = get("/api/holders")
    check(holders.get("ok") is True, holders)
    faucet = get("/api/faucet")
    check(faucet.get("demo") is True, faucet)
    check(
        janus_admin.admin_sign.keccak256(b"")
        == bytes.fromhex("c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"),
        "keccak",
    )
    signed = b"Sign in to the Janus explorer.\nabc"
    owner = janus_admin.admin_sign.address_from_secret(99)
    signature = janus_admin.admin_sign.sign_for_test(99, signed)
    check(janus_admin.admin_sign.recover_address(signed, signature) == owner, "recover")
    opened_admin = urllib.request.urlopen(base + "/admin", timeout=5)
    check(b"Operator desk" in opened_admin.read(), "admin page")
    janus_admin.save_gate(db, _db_lock, True, "Opening <later>.")
    closed_home = urllib.request.urlopen(base + "/faucet", timeout=5)
    closed_body = closed_home.read()
    check(b"Testnet is closed" in closed_body, "closed screen")
    check(b"Opening &lt;later&gt;." in closed_body, "closed message")
    still_admin = urllib.request.urlopen(base + "/admin", timeout=5)
    check(b"Operator desk" in still_admin.read(), "admin stays open")
    janus_admin.save_gate(db, _db_lock, False, "")
    reopened = urllib.request.urlopen(base + "/", timeout=5)
    check(b"Testnet is closed" not in reopened.read(), "gate reopened")
    _stop.set()
    desk.join()
    httpd.shutdown()
    if _sync_thread is not None:
        _sync_thread.join(timeout=3)
    close_db()
    if _demo_tmp is not None:
        _demo_tmp.cleanup()
    if problems:
        print("\n".join(problems))
        return 1
    print("explorer self-test ok")
    return 0


def main() -> int:
    global RPC_URL, BEACON_URL, BIND_HOST, BIND_PORT
    parser = argparse.ArgumentParser(description="Read the local Janus node and serve the explorer.")
    parser.add_argument("--demo", action="store_true", help="Serve a sample chain instead of the node.")
    parser.add_argument("--self-test", action="store_true", help="Check the sample chain, then exit.")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    RPC_URL = _env("JANUS_RPC", RPC_URL)
    BEACON_URL = _env("JANUS_BEACON", BEACON_URL)
    BIND_HOST = _env("JANUS_EXPLORER_HOST", BIND_HOST)
    BIND_PORT = int(_env("JANUS_EXPLORER_PORT", str(BIND_PORT)))
    if BIND_HOST not in ("127.0.0.1", "localhost", "::1"):
        print("Refusing to listen on a public address. Keep the explorer on localhost.")
        return 2
    boot(args.demo, BIND_PORT)
    if args.demo:
        print("Sample chain. This is not the VPS.")
    else:
        print(f"Reading the node at {RPC_URL}")
        print(f"Reading the beacon gateway at {BEACON_URL}")
    print(f"Open http://{BIND_HOST}:{BIND_PORT}/")
    print("This listens on localhost only. It is not open to the internet.")
    try:
        while not _stop.wait(3600):
            pass
    except KeyboardInterrupt:
        _stop.set()
    close_db()
    return 0


def _env(name: str, default: str) -> str:
    import os

    return os.environ.get(name, default)


if __name__ == "__main__":
    sys.exit(main())
