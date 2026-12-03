import assert from "node:assert/strict";
import test from "node:test";
import { keccak256 } from "../explorer/workshop/codec.mjs";

const CHAIN_ID = 36530n;
const HALVING = 12623040n;
const WEI = 10n ** 18n;
const CAP = 500_000_000n * WEI;
const PRIZES = [
  [17n, 3n],
  [8n, 2n],
  [4n, 1n],
  [2n, 1n],
  [1n, 1n],
  [1n, 0n],
];

function prize(slot, minted) {
  let era = slot / HALVING;
  if (era >= BigInt(PRIZES.length)) era = BigInt(PRIZES.length - 1);
  let finder = PRIZES[Number(era)][0] * WEI;
  let validator = PRIZES[Number(era)][1] * WEI;
  let room = CAP - minted;
  if (room <= 0n) return [0n, 0n];
  if (finder > room) finder = room;
  const left = room - finder;
  if (validator > left) validator = left;
  return [finder, validator];
}

function preimage(slot, parent, address, nonce) {
  const out = new Uint8Array(82);
  out.set(new TextEncoder().encode("JANUS1"), 0);
  const view = new DataView(out.buffer);
  view.setBigUint64(6, CHAIN_ID);
  view.setBigUint64(14, slot);
  out.set(parent, 22);
  out.set(address, 54);
  view.setBigUint64(74, nonce);
  return out;
}

function meets(hash, difficulty) {
  let value = 0n;
  for (const byte of hash) value = (value << 8n) + BigInt(byte);
  return value * difficulty < 2n ** 256n;
}

test("the prize is cut on the slot clock and stops at the cap", () => {
  assert.deepEqual(prize(0n, 0n), [17n * WEI, 3n * WEI]);
  assert.deepEqual(prize(HALVING, 0n), [8n * WEI, 2n * WEI]);
  assert.deepEqual(prize(HALVING * 2n, 0n), [4n * WEI, 1n * WEI]);
  assert.deepEqual(prize(HALVING * 3n, 0n), [2n * WEI, 1n * WEI]);
  assert.deepEqual(prize(HALVING * 4n, 0n), [1n * WEI, 1n * WEI]);
  assert.deepEqual(prize(HALVING * 5n, 0n), [1n * WEI, 0n]);
  assert.deepEqual(prize(0n, CAP - 10n), [10n, 0n]);
  assert.deepEqual(prize(0n, CAP), [0n, 0n]);
});

test("the paid address is inside the hash", () => {
  const parent = new Uint8Array(32);
  parent[31] = 0x22;
  const address = new Uint8Array(20);
  address[19] = 0x11;
  const other = new Uint8Array(20);
  other[19] = 0x12;
  const first = keccak256(preimage(4n, parent, address, 7n));
  const moved = keccak256(preimage(4n, parent, other, 7n));
  assert.equal(meets(first, 1n), true);
  assert.notEqual(Buffer.from(first).toString("hex"), Buffer.from(moved).toString("hex"));
});
