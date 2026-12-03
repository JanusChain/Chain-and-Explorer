import { keccak256 } from "/workshop/codec.mjs";

const TAG = new TextEncoder().encode("JANUS1");

function preimage(chainId, slot, parent, address, nonce) {
  const out = new Uint8Array(82);
  out.set(TAG, 0);
  const view = new DataView(out.buffer);
  view.setBigUint64(6, chainId);
  view.setBigUint64(14, slot);
  out.set(parent, 22);
  out.set(address, 54);
  view.setBigUint64(74, nonce);
  return out;
}

function hexToBytes(hex, size) {
  const body = String(hex).replace(/^0x/i, "");
  const padded = body.padStart(size * 2, "0").slice(-size * 2);
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function belowTarget(hash, target) {
  for (let i = 0; i < 32; i += 1) {
    if (hash[i] < target[i]) return true;
    if (hash[i] > target[i]) return false;
  }
  return true;
}

let running = false;
let nonce = 0n;

self.onmessage = (event) => {
  const job = event.data;
  if (job.kind === "stop") {
    running = false;
    return;
  }
  running = true;
  nonce = BigInt(job.nonce || "0");
  const chainId = BigInt(job.chainId);
  const slot = BigInt(job.slot);
  const parent = hexToBytes(job.parentHash, 32);
  const address = hexToBytes(job.address, 20);
  const target = hexToBytes(job.target, 32);
  const started = performance.now();
  let tried = 0;
  while (running) {
    for (let i = 0; i < 400; i += 1) {
      const hash = keccak256(preimage(chainId, slot, parent, address, nonce));
      tried += 1;
      if (belowTarget(hash, target)) {
        running = false;
        self.postMessage({ kind: "found", nonce: "0x" + nonce.toString(16), tried, ms: performance.now() - started });
        return;
      }
      nonce += 1n;
    }
    self.postMessage({ kind: "rate", tried, ms: performance.now() - started, nonce: nonce.toString() });
    if (performance.now() - started > 15000) {
      self.postMessage({ kind: "yield", nonce: nonce.toString() });
      return;
    }
  }
};
