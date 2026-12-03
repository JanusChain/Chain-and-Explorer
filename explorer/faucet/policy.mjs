// Claim rules for the testnet faucet. No keys and no network here.

export const TRANSFER_JANUS = 10n;
export const DAILY_CAP = 50;
export const TRANSFER_GAP_MS = 24 * 60 * 60 * 1000;

export function emptyBook(day) {
  return { day, dayCount: 0, claims: {} };
}

export function dayKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

// True when a 10 JANUS payment to this address is still inside the rolling day.
export function paidWithinDay(paidAt, now) {
  return typeof paidAt === "number" && Number.isFinite(paidAt) && paidAt > 0 && now - paidAt < TRANSFER_GAP_MS;
}

// Returns { ok, error, book }. `book` is a new object when the claim is allowed.
export function decide(book, addressKey, kind, now) {
  if (kind === "validator") {
    return { ok: false, error: "The faucet does not pay the stake." };
  }
  if (kind !== "transfer") {
    return { ok: false, error: "Choose test coins." };
  }
  const day = dayKey(now);
  const claims = { ...(book && book.claims ? book.claims : {}) };
  const prior = claims[addressKey] || {};
  const dayCount = book && book.day === day ? book.dayCount || 0 : 0;
  if (dayCount >= DAILY_CAP) {
    return {
      ok: false,
      error: "The faucet has already paid 50 claims today. Try again tomorrow.",
    };
  }
  if (kind === "transfer" && paidWithinDay(prior.transferAt, now)) {
    return {
      ok: false,
      error: "This address already received test coins in the last 24 hours.",
    };
  }
  const next = { ...prior, transferAt: now };
  claims[addressKey] = next;
  return {
    ok: true,
    book: { day, dayCount: dayCount + 1, claims },
  };
}
