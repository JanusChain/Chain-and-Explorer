// Local faucet signer. Listens on 127.0.0.1 only.
// The seed file is read here and is never sent to the explorer process.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { hexBody, kalFrom, janusToWei, openSeed, signAndSend } from "./lib.mjs";
import { DAILY_CAP, TRANSFER_GAP_MS, TRANSFER_JANUS, decide, paidWithinDay } from "./policy.mjs";

const HOST = process.env.FAUCET_HOST || "127.0.0.1";
const PORT = Number(process.env.FAUCET_PORT || "8790");
const RPC_URL = process.env.JANUS_RPC || "http://127.0.0.1:8545";
const SEED_FILE = process.env.FAUCET_SEED || "/opt/janus/faucet/secrets/seed";
const ADDRESS_FILE = process.env.FAUCET_ADDRESS || "/opt/janus/faucet/address";
const DATA_DIR = process.env.FAUCET_DATA || "/opt/janus/faucet/data";
const BOOK_FILE = path.join(DATA_DIR, "claims.json");

if (HOST !== "127.0.0.1" && HOST !== "localhost") {
  console.error("Refusing to listen on a public address.");
  process.exit(1);
}

function readSeed() {
  const stat = fs.statSync(SEED_FILE);
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
    console.error("The seed file must be mode 600. The faucet will not start.");
    process.exit(1);
  }
  const text = fs.readFileSync(SEED_FILE, "utf8").trim();
  const opened = openSeed(text);
  return opened.seed;
}

const seed = readSeed();
const signerBody = (hexBody(openSeed(seed).address) || "").toLowerCase();
let faucetKal = "";
try {
  faucetKal = fs.readFileSync(ADDRESS_FILE, "utf8").trim();
} catch {
  faucetKal = kalFrom(signerBody) || "";
}

const SLOT_SECONDS = 10;
const DAY_BLOCKS = Math.ceil(TRANSFER_GAP_MS / 1000 / SLOT_SECONDS) + 30;
const paidOnChain = new Map();
let scannedThrough = -1;
let scanLock = Promise.resolve();

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadBook() {
  if (!fs.existsSync(BOOK_FILE)) return { day: "", dayCount: 0, claims: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(BOOK_FILE, "utf8"));
    if (!parsed || typeof parsed !== "object" || typeof parsed.claims !== "object") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function balanceWei() {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "qrl_getBalance",
      params: [faucetKal, "latest"],
    }),
  });
  const payload = await response.json();
  if (!payload.result) return null;
  return BigInt(payload.result);
}

function saveBook(book) {
  const tmp = BOOK_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(book));
  fs.renameSync(tmp, BOOK_FILE);
}

function bodyKey(raw) {
  const body = hexBody(raw);
  return body ? body.toLowerCase() : null;
}

async function rpcCall(method, params) {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message || "The node rejected that.");
  return payload.result;
}

async function rpcBatch(calls) {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      calls.map((call, index) => ({
        jsonrpc: "2.0",
        id: index + 1,
        method: call.method,
        params: call.params,
      }))
    ),
  });
  const payload = await response.json();
  if (!Array.isArray(payload)) {
    const results = [];
    for (const call of calls) results.push(await rpcCall(call.method, call.params));
    return results;
  }
  const byId = new Map(payload.map((item) => [Number(item.id), item]));
  return calls.map((_, index) => {
    const item = byId.get(index + 1);
    if (!item || item.error) return null;
    return item.result;
  });
}

function noteBlock(block) {
  if (!block || !Array.isArray(block.transactions) || !signerBody) return;
  let stamp = 0;
  try {
    stamp = Number(BigInt(block.timestamp || "0x0")) * 1000;
  } catch {
    return;
  }
  if (!Number.isFinite(stamp) || stamp <= 0) return;
  for (const tx of block.transactions) {
    if (!tx || typeof tx !== "object") continue;
    if (bodyKey(tx.from) !== signerBody) continue;
    const to = bodyKey(tx.to);
    if (!to) continue;
    let value = 0n;
    try {
      value = BigInt(tx.value || "0x0");
    } catch {
      continue;
    }
    if (value !== janusToWei(TRANSFER_JANUS)) continue;
    const prior = paidOnChain.get(to) || 0;
    if (stamp > prior) paidOnChain.set(to, stamp);
  }
}

function prunePaid(now) {
  for (const [key, stamp] of paidOnChain) {
    if (now - stamp >= TRANSFER_GAP_MS) paidOnChain.delete(key);
  }
}

let announced = false;

async function catchUp() {
  if (!signerBody) throw new Error("The faucet address could not be read.");
  for (;;) {
    const head = Number(BigInt(await rpcCall("qrl_blockNumber", [])));
    let from = scannedThrough < 0 ? Math.max(0, head - DAY_BLOCKS) : scannedThrough + 1;
    if (from > head) break;
    while (from <= head) {
      const end = Math.min(head, from + 19);
      const calls = [];
      for (let number = from; number <= end; number += 1) {
        calls.push({ method: "qrl_getBlockByNumber", params: ["0x" + number.toString(16), true] });
      }
      const blocks = await rpcBatch(calls);
      for (const block of blocks) {
        if (!block) throw new Error("A block could not be read.");
        noteBlock(block);
      }
      scannedThrough = end;
      from = end + 1;
    }
  }
  prunePaid(Date.now());
  if (!announced) {
    announced = true;
    console.log("Faucet checked the last day of payments through block " + scannedThrough);
  }
}

function withScan(work) {
  const run = scanLock.then(work, work);
  scanLock = run.then(
    () => {},
    () => {}
  );
  return run;
}

function watchPayments() {
  const run = () => {
    withScan(() => catchUp())
      .catch(() => {})
      .finally(() => {
        setTimeout(run, 4000);
      });
  };
  run();
}

let queue = Promise.resolve();
function enqueue(work) {
  const run = queue.then(work, work);
  queue = run.then(
    () => {},
    () => {}
  );
  return run;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function formatJanus(wei) {
  const value = BigInt(wei);
  const whole = value / 10n ** 18n;
  const frac = (value % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? whole.toString() + "." + frac : whole.toString();
}

async function faucetBalance() {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "qrl_getBalance",
      params: [faucetKal, "latest"],
    }),
  });
  const payload = await response.json();
  if (!payload.result) return null;
  return formatJanus(payload.result);
}

async function claim(address, kind) {
  const shown = kalFrom(address);
  if (!shown) return { status: 400, body: { ok: false, error: "That is not a Janus address." } };
  if (kind === "validator") {
    return {
      status: 200,
      body: { ok: false, error: "The faucet does not pay the stake. After a yes, deposit your own 40,000 JANUS from the wallet." },
    };
  }
  const key = shown.slice(3).toLowerCase();
  const amount = TRANSFER_JANUS;
  let wei;
  try {
    wei = await balanceWei();
  } catch {
    wei = null;
  }
  if (wei == null) {
    return { status: 200, body: { ok: false, error: "The faucet balance could not be read." } };
  }
  if (wei < janusToWei(amount)) {
    return {
      status: 200,
      body: { ok: false, error: "The faucet is empty. It needs more test coins before it can pay this." },
    };
  }
  if (kind === "transfer") {
    try {
      await withScan(() => catchUp());
    } catch {
      return {
        status: 200,
        body: { ok: false, error: "The faucet could not check recent payments. Nothing was sent." },
      };
    }
    if (paidWithinDay(paidOnChain.get(key) || 0, Date.now())) {
      return {
        status: 200,
        body: { ok: false, error: "This address already received test coins in the last 24 hours." },
      };
    }
  }
  const current = loadBook();
  if (!current) {
    return {
      status: 200,
      body: { ok: false, error: "The faucet record could not be read. Claims are paused." },
    };
  }
  const decision = decide(current, key, kind, Date.now());
  if (!decision.ok) return { status: 200, body: { ok: false, error: decision.error } };
  saveBook(decision.book);
  try {
    const hash = await signAndSend({
      seed,
      to: shown,
      valueWei: janusToWei(amount),
      rpcUrl: RPC_URL,
    });
    if (kind === "transfer") paidOnChain.set(key, Date.now());
    return {
      status: 200,
      body: { ok: true, hash, amount: amount.toString(), address: shown },
    };
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    const kept =
      kind === "transfer" &&
      (error.stage === "unknown" || /already known|nonce too low/i.test(message));
    if (kept) paidOnChain.set(key, Date.now());
    else saveBook(current);
    const friendly = /insufficient funds/i.test(message)
      ? "The faucet is empty. It needs more test coins before it can pay this."
      : kept
        ? "This claim may already have been sent. This address cannot claim again for 24 hours."
        : message.slice(0, 300);
    return { status: 200, body: { ok: false, error: friendly } };
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/health") {
    faucetBalance()
      .then((balanceJanus) => {
        sendJson(res, 200, {
          ok: true,
          transferJanus: TRANSFER_JANUS.toString(),
          dailyCap: DAILY_CAP,
          address: faucetKal,
          balanceJanus,
        });
      })
      .catch(() => {
        sendJson(res, 200, {
          ok: true,
          transferJanus: TRANSFER_JANUS.toString(),
          dailyCap: DAILY_CAP,
          address: faucetKal,
          balanceJanus: null,
        });
      });
    return;
  }
  if (req.method === "POST" && url.pathname === "/claim") {
    const length = Number(req.headers["content-length"] || "0");
    if (!Number.isFinite(length) || length < 0 || length > 4096) {
      sendJson(res, 413, { ok: false, error: "That request is too large." });
      return;
    }
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let incoming;
      try {
        incoming = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        sendJson(res, 400, { ok: false, error: "Send JSON." });
        return;
      }
      if (incoming.kind === "validator") {
        sendJson(res, 200, {
          ok: false,
          error: "The faucet does not pay the stake. After a yes, deposit your own 40,000 JANUS from the wallet.",
        });
        return;
      }
      enqueue(() => claim(incoming.address, incoming.kind))
        .then((result) => sendJson(res, result.status, result.body))
        .catch(() => sendJson(res, 500, { ok: false, error: "The faucet could not finish that claim." }));
    });
    return;
  }
  sendJson(res, 404, { ok: false, error: "Unknown request." });
});

server.listen(PORT, HOST, () => {
  console.log(`Janus faucet on http://${HOST}:${PORT}/`);
  console.log("The seed stays in this process. It is not printed.");
  watchPayments();
});
