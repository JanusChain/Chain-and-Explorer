"""Operator desk: wallet login, the public gate, and validator applications."""

from __future__ import annotations

import html
import secrets
import threading
import time

import admin_sign

ADMIN_ADDRESS = admin_sign.ADMIN_ADDRESS
SESSION_SECONDS = 12 * 60 * 60
_lock = threading.Lock()
_sessions: dict[str, float] = {}
_nonces: dict[str, float] = {}


def issue_nonce() -> dict:
    token = secrets.token_urlsafe(24)
    with _lock:
        _drop(_nonces)
        _nonces[token] = time.time() + 300
    message = "Sign in to the Janus explorer.\n" + token
    return {"ok": True, "message": message}


def login(address: object, signature: object, message: object) -> tuple[int, dict, str | None]:
    if not isinstance(address, str) or not isinstance(signature, str) or not isinstance(message, str):
        return 400, {"ok": False, "error": "Send the address, the message, and the signature."}, None
    if not message.startswith("Sign in to the Janus explorer.\n"):
        return 200, {"ok": False, "error": "That sign-in message is not for this desk."}, None
    nonce = message.split("\n", 1)[1]
    now = time.time()
    with _lock:
        expires = _nonces.pop(nonce, 0)
    if expires < now:
        return 200, {"ok": False, "error": "That sign-in request expired. Connect again."}, None
    raw = signature[2:] if signature.startswith("0x") else signature
    try:
        sig = bytes.fromhex(raw)
    except ValueError:
        return 200, {"ok": False, "error": "That signature is not hex."}, None
    recovered = admin_sign.recover_address(message.encode(), sig)
    if recovered is None or recovered != address.lower() or recovered != ADMIN_ADDRESS:
        return 200, {"ok": False, "error": "That wallet is not the operator."}, None
    token = secrets.token_urlsafe(32)
    with _lock:
        _drop(_sessions)
        _sessions[token] = now + SESSION_SECONDS
    return 200, {"ok": True, "address": ADMIN_ADDRESS}, token


def logout(token: str | None) -> None:
    if token:
        with _lock:
            _sessions.pop(token, None)


def session_ok(token: str | None) -> bool:
    if not token:
        return False
    now = time.time()
    with _lock:
        expires = _sessions.get(token, 0)
        if expires < now:
            _sessions.pop(token, None)
            return False
    return True


def cookie_token(header: str | None) -> str | None:
    if not header:
        return None
    for part in header.split(";"):
        name, _, value = part.strip().partition("=")
        if name == "janus_admin" and value:
            return value
    return None


def _drop(store: dict[str, float]) -> None:
    now = time.time()
    stale = [key for key, expires in store.items() if expires < now]
    for key in stale:
        store.pop(key, None)


def gate_sql() -> str:
    return """
        CREATE TABLE IF NOT EXISTS site_gate (
          id INTEGER PRIMARY KEY,
          closed INTEGER NOT NULL,
          message TEXT NOT NULL,
          updated INTEGER NOT NULL
        );
    """


def gate_state(db, lock) -> dict:
    with lock:
        row = db().execute("SELECT closed, message FROM site_gate WHERE id=1").fetchone()
    if not row:
        return {"closed": False, "message": ""}
    return {"closed": bool(row[0]), "message": row[1] or ""}


def save_gate(db, lock, closed: object, message: object) -> tuple[int, dict]:
    if not isinstance(closed, bool):
        return 400, {"ok": False, "error": "Say whether the testnet is open or closed."}
    if message is None:
        text = ""
    elif not isinstance(message, str):
        return 400, {"ok": False, "error": "The message has to be text."}
    else:
        text = " ".join(message.split())
    if len(text) > 280:
        return 400, {"ok": False, "error": "The message has to be 280 characters or fewer."}
    with lock:
        connection = db()
        connection.execute(
            """
            INSERT INTO site_gate (id, closed, message, updated)
            VALUES (1, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              closed=excluded.closed,
              message=excluded.message,
              updated=excluded.updated
            """,
            (1 if closed else 0, text, int(time.time())),
        )
        connection.commit()
    return 200, {"ok": True, "closed": closed, "message": text}


def list_applications(db, lock) -> dict:
    with lock:
        rows = db().execute(
            "SELECT id, address, runner, note, pubkey, status, created FROM application ORDER BY id DESC LIMIT 100"
        ).fetchall()
    applications = []
    for row in rows:
        pubkey = row[4] or ""
        applications.append(
            {
                "id": int(row[0]),
                "address": row[1],
                "runner": row[2],
                "note": row[3],
                "pubkey": pubkey[:18] + "…" + pubkey[-8:] if len(pubkey) > 30 else pubkey,
                "status": row[5],
                "created": int(row[6]),
            }
        )
    return {"ok": True, "applications": applications}


def decide(db, lock, application_id: object, action: object) -> tuple[int, dict]:
    if not isinstance(application_id, int) or action not in ("approve", "reject"):
        return 400, {"ok": False, "error": "Name the application and approve or reject it."}
    status = "approved" if action == "approve" else "rejected"
    with lock:
        cursor = db().execute(
            "UPDATE application SET status=? WHERE id=? AND status='pending'",
            (status, application_id),
        )
        db().commit()
        changed = cursor.rowcount
    if not changed:
        return 200, {"ok": False, "error": "That application is not waiting."}
    return 200, {"ok": True, "status": status}


def closed_html(message: str) -> str:
    note = f'<p class="lede">{html.escape(message)}</p>' if message else ""
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Testnet is closed — Janus</title>
  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/css/explorer.css">
</head>
<body>
  <main class="closed-screen">
    <img src="/assets/favicon.svg" alt="" width="96" height="96">
    <h1>Testnet is closed</h1>
    {note}
  </main>
</body>
</html>
"""
