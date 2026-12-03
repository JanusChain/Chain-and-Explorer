import test from "node:test";
import assert from "node:assert/strict";
import { decide, emptyBook, paidWithinDay, TRANSFER_GAP_MS } from "./policy.mjs";

const now = Date.UTC(2026, 9, 19, 12, 0, 0);

test("a transfer claim is allowed once per day", () => {
  const first = decide(emptyBook("2026-10-19"), "aa", "transfer", now);
  assert.equal(first.ok, true);
  const second = decide(first.book, "aa", "transfer", now + 1000);
  assert.equal(second.ok, false);
  const nextDay = decide(first.book, "aa", "transfer", now + 25 * 60 * 60 * 1000);
  assert.equal(nextDay.ok, true);
});

test("the faucet does not pay a validator stake", () => {
  const result = decide(emptyBook("2026-10-19"), "aa", "validator", now);
  assert.equal(result.ok, false);
  assert.match(result.error, /does not pay the stake/);
});

test("a payment still blocks the same address 23 hours later", () => {
  assert.equal(paidWithinDay(now, now + 23 * 60 * 60 * 1000), true);
  assert.equal(paidWithinDay(now, now + TRANSFER_GAP_MS), false);
  assert.equal(paidWithinDay(0, now), false);
});

test("the day stops at 50 claims", () => {
  let book = emptyBook("2026-10-19");
  for (let i = 0; i < 50; i += 1) {
    const result = decide(book, "addr" + i, "transfer", now);
    assert.equal(result.ok, true);
    book = result.book;
  }
  const extra = decide(book, "overflow", "transfer", now);
  assert.equal(extra.ok, false);
});
