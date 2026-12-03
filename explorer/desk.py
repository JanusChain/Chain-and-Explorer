"""Holders, ergon, faucet, and validator applications for the explorer."""

from __future__ import annotations

import json
import os
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from apply_logic import clean_note, clean_runner, parse_deposit

G = None
MINE_LIMIT = 6 * 60 * 60
ERGON_PRIZES = ((17, 3), (8, 2), (4, 1), (2, 1), (1, 1), (1, 0))
ERGON_HALVING = 12_623_040
ERGON_COUNTER = "0000000000000000000000000000000000000015"
FAUCET_URL = "http://127.0.0.1:8790"
ALLOWED_RPC = {
    "qrl_chainId",
    "qrl_blockNumber",
    "qrl_getBalance",
    "qrl_getTransactionCount",
    "qrl_gasPrice",
    "qrl_maxPriorityFeePerGas",
    "qrl_estimateGas",
    "qrl_call",
    "qrl_getCode",
    "qrl_getLogs",
    "qrl_sendRawTransaction",
    "qrl_getTransactionByHash",
    "qrl_getTransactionReceipt",
    "qrl_getWork",
    "qrl_submitWork",
    "net_version",
}
_holders_lock = threading.Lock()
_ergon_cache: dict = {"at": 0.0, "body": None}
_holder_thread: threading.Thread | None = None


def bind(module) -> None:
    global G
    G = module


def _g(name: str):
    if G is None:
        raise RuntimeError("explorer desk is not bound")
    return getattr(G, name)


def tables_sql() -> str:
    return """
        CREATE TABLE IF NOT EXISTS holder (
          body TEXT PRIMARY KEY,
          display TEXT NOT NULL,
          wei TEXT NOT NULL,
          sort_key TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS mine_pass (
          token TEXT PRIMARY KEY,
          body TEXT NOT NULL,
          created INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS mine_day (
          body TEXT NOT NULL,
          day TEXT NOT NULL,
          seconds INTEGER NOT NULL,
          seen INTEGER NOT NULL,
          PRIMARY KEY (body, day)
        );
        CREATE TABLE IF NOT EXISTS application (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          address TEXT NOT NULL,
          runner TEXT NOT NULL,
          note TEXT NOT NULL,
          pubkey TEXT NOT NULL,
          status TEXT NOT NULL,
          created INTEGER NOT NULL
        );
    """


def start() -> None:
    global _holder_thread
    if _holder_thread and _holder_thread.is_alive():
        return
    _holder_thread = threading.Thread(target=holder_loop, name="janus-holders", daemon=True)
    _holder_thread.start()


def join(timeout: float = 3) -> None:
    if _holder_thread is not None:
        _holder_thread.join(timeout=timeout)


def captcha_error(token: object, action: str) -> str | None:
    if _g("DEMO"):
        return None
    secret = os.environ.get("JANUS_RECAPTCHA_SECRET", "")
    if not secret:
        return None
    if not isinstance(token, str) or not token.strip() or len(token) > 4000:
        return "The person check did not complete. Try again."
    body = urllib.parse.urlencode({"secret": secret, "response": token.strip()}).encode()
    request = urllib.request.Request(
        "https://www.google.com/recaptcha/api/siteverify",
        data=body,
        headers={"content-type": "application/x-www-form-urlencoded"},
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            payload = json.loads(response.read().decode())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        return "The captcha check did not answer. Try again."
    if not isinstance(payload, dict) or payload.get("success") is not True:
        return "The captcha was not accepted. Try again."
    if payload.get("action") not in (None, "", action):
        return "The captcha was not accepted. Try again."
    return None


def decode_ergon(extra: object) -> dict | None:
    if not isinstance(extra, str):
        return None
    body = extra[2:] if extra.startswith(("0x", "0X")) else extra
    if len(body) != 64 or any(char not in "0123456789abcdefABCDEF" for char in body):
        return None
    raw = bytes.fromhex(body)
    if raw[0] != 1 or raw[29:] != b"\x00\x00\x00":
        return None
    return {
        "nonce": str(int.from_bytes(raw[1:9], "big")),
        "body": raw[9:29].hex(),
        "address": "JAN" + raw[9:29].hex(),
    }


def ergon_prize(slot: int, minted: int) -> tuple[int, int]:
    wei = _g("WEI")
    era = slot // ERGON_HALVING
    if era >= len(ERGON_PRIZES):
        era = len(ERGON_PRIZES) - 1
    finder = ERGON_PRIZES[era][0] * wei
    validator = ERGON_PRIZES[era][1] * wei
    room = 500_000_000 * wei - minted
    if room <= 0:
        return 0, 0
    if finder > room:
        finder = room
    left = room - finder
    if validator > left:
        validator = left
    return finder, validator


def ergon_stats() -> dict:
    now = time.time()
    if _ergon_cache["body"] is not None and now - _ergon_cache["at"] < 10:
        return _ergon_cache["body"]
    work = _g("call_quiet")("qrl_getWork", [])
    counter = _g("parse_address")("JAN" + ERGON_COUNTER)
    stored = None
    if counter is not None:
        try:
            stored = _g("rpc_address")("qrl_getStorageAt", counter, ["0x0", "latest"])
        except _g("NodeError"):
            stored = None
    if not isinstance(work, dict) or not isinstance(stored, str):
        return {"ok": False, "error": "The chain has not answered yet."}
    slot = _g("hex_int")(work.get("slot"))
    difficulty = _g("hex_int")(work.get("difficulty"))
    minted = _g("hex_int")(stored)
    tail = 500_000_000 * _g("WEI")
    if minted < 0:
        minted = 0
    if minted > tail:
        minted = tail
    finder, validator = ergon_prize(slot, minted)
    coin = _g("format_coin")
    body = {
        "ok": True,
        "mined": coin(minted),
        "left": coin(tail - minted),
        "difficulty": f"{difficulty:,}",
        "finder": coin(finder),
        "validator": coin(validator),
        "slot": f"{slot:,}",
    }
    _ergon_cache["at"] = now
    _ergon_cache["body"] = body
    return body


def list_ergon(address_text: str, limit: int = 40) -> list[dict] | None:
    parsed = _g("parse_address")(address_text)
    if parsed is None:
        return None
    limit = min(max(limit, 1), 50)
    with _g("_db_lock"):
        rows = _g("db")().execute("SELECT num, ts, raw FROM blocks ORDER BY num DESC").fetchall()
    found = []
    with _g("_db_lock"):
        start_row = _g("db")().execute("SELECT ts FROM blocks WHERE num=0").fetchone()
    start = int(start_row[0]) if start_row else 0
    for number, stamp, raw in rows:
        try:
            block = json.loads(raw)
        except json.JSONDecodeError:
            continue
        ergon = decode_ergon(block.get("extraData"))
        if not ergon or ergon["body"] != parsed["body"]:
            continue
        slot = (int(stamp) - start) // 10 if start and int(stamp) >= start else 0
        finder, validator = ergon_prize(slot, 0)
        coin = _g("format_coin")
        found.append(
            {
                "block": int(number),
                "time": _g("clock")(int(stamp)) if stamp else "",
                "address": ergon["address"],
                "nonce": ergon["nonce"],
                "finder": coin(finder),
                "validator": coin(validator),
                "href": f"/block?id={int(number)}",
            }
        )
        if len(found) >= limit:
            break
    return found


def mine_day(now: float | None = None) -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(now or time.time()))


def mine_accrue(body: str, now: int | None = None) -> int:
    now = int(now if now is not None else time.time())
    day = mine_day(now)
    with _g("_db_lock"):
        connection = _g("db")()
        row = connection.execute(
            "SELECT seconds, seen FROM mine_day WHERE body=? AND day=?",
            (body, day),
        ).fetchone()
        if row is None:
            connection.execute(
                "INSERT INTO mine_day (body, day, seconds, seen) VALUES (?, ?, 0, ?)",
                (body, day, now),
            )
            connection.commit()
            return MINE_LIMIT
        seconds, seen = int(row[0]), int(row[1])
        delta = max(0, min(20, now - seen))
        seconds = min(MINE_LIMIT, seconds + delta)
        connection.execute(
            "UPDATE mine_day SET seconds=?, seen=? WHERE body=? AND day=?",
            (seconds, now, body, day),
        )
        connection.commit()
    return max(0, MINE_LIMIT - seconds)


def mine_open(incoming: dict) -> tuple[int, dict]:
    parsed = _g("parse_address")(incoming.get("address") if isinstance(incoming.get("address"), str) else "")
    if parsed is None:
        return 400, {"ok": False, "error": "That is not a Janus address."}
    rejected = captcha_error(incoming.get("captcha"), "mine")
    if rejected:
        return 200, {"ok": False, "error": rejected}
    left = mine_accrue(parsed["body"])
    if left <= 0:
        return 200, {
            "ok": False,
            "error": "This address has used its 6 hours for today. It can search again after 00:00 UTC.",
        }
    token = secrets.token_hex(16)
    with _g("_db_lock"):
        _g("db")().execute(
            "INSERT INTO mine_pass (token, body, created) VALUES (?, ?, ?)",
            (token, parsed["body"], int(time.time())),
        )
        _g("db")().commit()
    return 200, {"ok": True, "pass": token, "secondsLeft": left, "address": parsed["display"]}


def mine_pass_body(token: object) -> str | None:
    if not isinstance(token, str) or len(token) != 32:
        return None
    if any(char not in "0123456789abcdef" for char in token):
        return None
    with _g("_db_lock"):
        row = _g("db")().execute("SELECT body FROM mine_pass WHERE token=?", (token,)).fetchone()
    return str(row[0]) if row else None


def mine_beat(incoming: dict) -> tuple[int, dict]:
    body = mine_pass_body(incoming.get("pass"))
    if not body:
        return 200, {"ok": False, "error": "Start from the Ergon page. The person check has to pass first."}
    left = mine_accrue(body)
    if left <= 0:
        return 200, {
            "ok": False,
            "error": "This address has used its 6 hours for today. It can search again after 00:00 UTC.",
        }
    return 200, {"ok": True, "secondsLeft": left}


def mine_submit_error(incoming: dict) -> str | None:
    params = incoming.get("params")
    if not isinstance(params, list) or len(params) < 2:
        return "Send the guess the chain asked for."
    parsed = _g("parse_address")(params[1] if isinstance(params[1], str) else "")
    body = mine_pass_body(incoming.get("minePass"))
    if not body or parsed is None or body != parsed["body"]:
        return "Start from the Ergon page. The person check has to pass before a guess is sent."
    if mine_accrue(body) <= 0:
        return "This address has used its 6 hours for today. It can search again after 00:00 UTC."
    return None


def logs_shape(params: object) -> str | None:
    if not isinstance(params, list) or len(params) != 1 or not isinstance(params[0], dict):
        return "Name a log filter."
    filt = params[0]
    address = filt.get("address")
    if address is not None and (not isinstance(address, str) or len(address) > 80):
        return "Name one contract."

    def block_number(name: str):
        raw = filt.get(name)
        if not isinstance(raw, str) or not raw.startswith("0x"):
            return None
        try:
            return int(raw, 16)
        except ValueError:
            return None

    start = block_number("fromBlock")
    end = block_number("toBlock")
    if start is None or end is None:
        return "Name a block range in hex."
    if end < start or end - start > 5000:
        return "Ask for at most 5000 blocks at a time."
    topics = filt.get("topics")
    if topics is not None and (not isinstance(topics, list) or len(topics) > 4):
        return "That topic filter is too wide."
    return None


def call_shape(params: object) -> str | None:
    if not isinstance(params, list) or not params or not isinstance(params[0], dict):
        return "A call needs the contract and the data."
    data = params[0].get("data") or "0x"
    body = data[2:] if isinstance(data, str) and data.startswith("0x") else None
    if body is None or len(data) > 100_000 or len(body) % 2 or any(char not in "0123456789abcdefABCDEF" for char in body):
        return "Call data has to be hex, and not that large."
    target = params[0].get("to")
    if target is not None and (not isinstance(target, str) or len(target) > 80):
        return "Name the contract address."
    return None


def proxy_rpc(raw: bytes) -> tuple[int, dict]:
    try:
        incoming = json.loads(raw.decode())
    except (UnicodeDecodeError, json.JSONDecodeError):
        return 400, {"ok": False, "error": "Send JSON."}
    method = incoming.get("method")
    params = incoming.get("params")
    if method not in ALLOWED_RPC or not isinstance(params, list):
        return 200, {"ok": False, "error": "That call is not available on the public testnet."}
    if method == "qrl_submitWork":
        rejected = mine_submit_error(incoming)
        if rejected:
            return 200, {"ok": False, "error": rejected}
    if method == "qrl_call":
        rejected = call_shape(params)
        if rejected:
            return 400, {"ok": False, "error": rejected}
    if method == "qrl_getLogs":
        rejected = logs_shape(params)
        if rejected:
            return 400, {"ok": False, "error": rejected}
    if method == "qrl_sendRawTransaction":
        blob = params[0] if params else ""
        if len(params) != 1 or not isinstance(blob, str) or not blob.startswith("0x"):
            return 400, {"ok": False, "error": "A signed transaction is a hex string."}
        if len(blob) > 180000:
            return 413, {"ok": False, "error": "That transaction is too large."}
    request = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    try:
        outgoing = urllib.request.Request(
            _g("RPC_URL"),
            data=request,
            headers={"content-type": "application/json"},
        )
        with urllib.request.urlopen(outgoing, timeout=20) as response:
            payload = json.loads(response.read().decode())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        return 200, {"ok": False, "error": _g("node_down_message")(exc)}
    if isinstance(payload, dict) and payload.get("error"):
        message = payload["error"].get("message") if isinstance(payload["error"], dict) else "The node rejected that."
        return 200, {"ok": False, "error": str(message)[:300]}
    return 200, {"ok": True, "result": payload.get("result") if isinstance(payload, dict) else None}


def parse_wei(value: object) -> int:
    if isinstance(value, int):
        return value
    text = str(value or "0").strip()
    if text.startswith(("0x", "0X")):
        return _g("hex_int")(text)
    if not text or any(char not in "0123456789" for char in text):
        return 0
    return int(text)


def meta_value(key: str) -> str:
    with _g("_db_lock"):
        row = _g("db")().execute("SELECT v FROM meta WHERE k=?", (key,)).fetchone()
    return "" if row is None else str(row[0])


def set_meta(key: str, value: str) -> None:
    with _g("_db_lock"):
        connection = _g("db")()
        connection.execute(
            "INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
            (key, value),
        )
        connection.commit()


def save_holders(found: dict[str, tuple[str, str, str]], seen: int, note: str) -> None:
    with _g("_db_lock"):
        connection = _g("db")()
        connection.execute("DELETE FROM holder")
        connection.executemany(
            "INSERT INTO holder (body, display, wei, sort_key) VALUES (?, ?, ?, ?)",
            [(body, *row) for body, row in found.items()],
        )
        connection.execute(
            "INSERT INTO meta (k, v) VALUES ('holder_accounts', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
            (str(seen),),
        )
        connection.execute(
            "INSERT INTO meta (k, v) VALUES ('holder_note', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
            (note,),
        )
        connection.commit()


def indexed_holder_addresses() -> dict[str, str]:
    found: dict[str, str] = {}
    with _g("_db_lock"):
        connection = _g("db")()
        rows = connection.execute(
            """
            SELECT sender_body, sender_display FROM txs
            WHERE sender_body IS NOT NULL AND sender_display IS NOT NULL
            UNION
            SELECT recipient_body, recipient_display FROM txs
            WHERE recipient_body IS NOT NULL AND recipient_display IS NOT NULL
            """
        ).fetchall()
        fees = connection.execute(
            "SELECT DISTINCT fee FROM blocks WHERE fee IS NOT NULL AND fee != ''"
        ).fetchall()
    for body, display in rows:
        found[str(body)] = str(display)
    for (fee,) in fees:
        parsed = _g("parse_address")(fee)
        if parsed:
            found[parsed["body"]] = parsed["display"]
    return found


def refresh_holders_from_index() -> bool:
    addresses = indexed_holder_addresses()
    if not addresses and _g("indexed_height")() < 0:
        set_meta("holder_note", "The explorer has not stored a block yet. The saved list is unchanged.")
        return False
    found: dict[str, tuple[str, str, str]] = {}
    items = list(addresses.items())
    for offset in range(0, len(items), 40):
        chunk = items[offset : offset + 40]
        for body, display in chunk:
            parsed = _g("parse_address")(display)
            if parsed is None:
                continue
            try:
                result = _g("rpc_address")("qrl_getBalance", parsed, ["latest"])
            except _g("NodeError"):
                set_meta("holder_note", "The node did not return balances. The saved list is unchanged.")
                return False
            wei = parse_wei(result)
            if wei <= 0:
                continue
            found[body] = (display, str(wei), f"{wei:078d}")
        if _g("_stop").wait(0.02):
            return False
    save_holders(found, len(addresses), "Addresses named in a stored block, with the balance the node reports now.")
    return True


def refresh_holders() -> bool:
    with _holders_lock:
        return refresh_holders_from_index()


def holder_loop() -> None:
    while not _g("_stop").is_set():
        try:
            ok = refresh_holders()
        except (sqlite3.Error, ValueError, OSError):
            ok = False
        if _g("_stop").wait(120 if ok else 30):
            return


def api_holders(page: int) -> dict:
    per_page = 50
    if page < 1:
        page = 1
    with _g("_db_lock"):
        total = int(_g("db")().execute("SELECT COUNT(*) FROM holder").fetchone()[0])
        pages = max(1, (total + per_page - 1) // per_page)
        if page > pages:
            page = pages
        chosen = _g("db")().execute(
            "SELECT display, wei FROM holder ORDER BY sort_key DESC LIMIT ? OFFSET ?",
            (per_page, (page - 1) * per_page),
        ).fetchall()
    accounts = meta_value("holder_accounts")
    note = meta_value("holder_note") or "The holder list is being read from the node. Refresh this page in a moment."
    return {
        "ok": True,
        "holders": total,
        "seen": int(accounts) if accounts.isdigit() else total,
        "page": page,
        "pages": pages,
        "rows": [{"address": display, "balance": _g("format_coin")(int(wei))} for display, wei in chosen],
        "note": note,
    }


def faucet_status() -> dict:
    if _g("DEMO"):
        return {
            "ok": True,
            "demo": True,
            "transferJanus": "10",
            "dailyCap": 50,
            "balanceJanus": "2500000",
            "address": "JAN" + "ab" * 20,
        }
    try:
        with urllib.request.urlopen(FAUCET_URL + "/health", timeout=3) as response:
            payload = json.loads(response.read().decode())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        return {"ok": False, "error": "The faucet on this machine is not answering."}
    if not isinstance(payload, dict):
        return {"ok": False, "error": "The faucet on this machine is not answering."}
    return payload


def proxy_faucet(raw: bytes) -> tuple[int, dict]:
    if _g("DEMO"):
        return 200, {"ok": False, "error": "This sample chain has no faucet."}
    try:
        incoming = json.loads(raw.decode())
    except (UnicodeDecodeError, json.JSONDecodeError):
        return 400, {"ok": False, "error": "Send JSON."}
    address = incoming.get("address") if isinstance(incoming, dict) else None
    kind = incoming.get("kind") if isinstance(incoming, dict) else None
    if not isinstance(address, str) or kind not in ("transfer", "validator"):
        return 400, {"ok": False, "error": "Send an address and a claim type."}
    if kind == "validator":
        return 200, {"ok": False, "error": "The faucet does not pay the stake. Deposit 40,000 JANUS from the wallet."}
    rejected = captcha_error(incoming.get("captcha") if isinstance(incoming, dict) else None, "faucet")
    if rejected:
        return 200, {"ok": False, "error": rejected}
    request = urllib.request.Request(
        FAUCET_URL + "/claim",
        data=json.dumps({"address": address, "kind": kind}).encode(),
        headers={"content-type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = json.loads(response.read().decode())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        return 200, {"ok": False, "error": "The faucet on this machine is not answering."}
    if not isinstance(payload, dict):
        return 200, {"ok": False, "error": "The faucet on this machine is not answering."}
    return 200, payload


def submit_application(incoming: dict) -> tuple[int, dict]:
    parsed_address = _g("parse_address")(incoming.get("address") if isinstance(incoming.get("address"), str) else "")
    if parsed_address is None:
        return 400, {"ok": False, "error": "That is not a Janus address."}
    runner = clean_runner(incoming.get("runner"))
    if runner is None:
        return 400, {"ok": False, "error": "Name who will run the validator. Keep it under 80 characters."}
    note = clean_note(incoming.get("note"))
    if note is None:
        return 400, {"ok": False, "error": "The note is too long."}
    rejected = captcha_error(incoming.get("captcha"), "apply")
    if rejected:
        return 200, {"ok": False, "error": rejected}
    deposit = parse_deposit(incoming.get("deposit"))
    if isinstance(deposit, str):
        return 200, {"ok": False, "error": deposit}
    with _g("_db_lock"):
        cursor = _g("db")().execute(
            """
            INSERT INTO application (address, runner, note, pubkey, status, created)
            VALUES (?, ?, ?, ?, 'pending', ?)
            """,
            (parsed_address["display"], runner, note, deposit["pubkey"], int(time.time())),
        )
        _g("db")().commit()
        application_id = int(cursor.lastrowid)
    return 200, {"ok": True, "id": application_id}


def application_for(address: str) -> dict:
    parsed = _g("parse_address")(address)
    if parsed is None:
        return {"ok": False, "error": "That is not a Janus address."}
    with _g("_db_lock"):
        row = _g("db")().execute(
            "SELECT id, status, note FROM application WHERE lower(address)=? ORDER BY id DESC LIMIT 1",
            (parsed["display"].lower(),),
        ).fetchone()
    if row is None:
        return {"ok": True, "application": None}
    return {"ok": True, "application": {"id": int(row[0]), "status": row[1], "note": row[2]}}


def read_json(raw: bytes) -> dict | None:
    try:
        incoming = json.loads(raw.decode())
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    return incoming if isinstance(incoming, dict) else None


def handle_post(path: str, raw: bytes) -> tuple[int, dict]:
    if path == "/api/rpc":
        return proxy_rpc(raw)
    incoming = read_json(raw)
    if incoming is None:
        return 400, {"ok": False, "error": "Send JSON."}
    if path == "/api/mine/open":
        return mine_open(incoming)
    if path == "/api/mine/beat":
        return mine_beat(incoming)
    if path == "/api/faucet":
        return proxy_faucet(raw)
    if path == "/api/apply":
        return submit_application(incoming)
    return 404, {"ok": False, "error": "Unknown request."}
