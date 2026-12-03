# Janus explorer

Reads the Janus node on this machine and shows blocks, transactions, accounts, and validators.

Accounts are JAN plus 40 hex characters. Amounts are JANUS, 18 decimals. Chain id 36530.

It listens on `127.0.0.1:8787` only. The public domain is a reverse proxy to that address. See the repository README for the VPS steps.

A sample chain, on a computer that is not the VPS:

```bash
python3 server.py --demo
```

Then open `http://127.0.0.1:8787/`.
