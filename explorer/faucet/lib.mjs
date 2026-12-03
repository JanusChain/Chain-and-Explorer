// Signing for the faucet and for the one-time genesis transfer.
// The seed is an argument. This file never reads a secret itself and never prints one.

import { create, decrypt, seedToAccount, signTransaction } from "@theqrl/web3-qrl-accounts";
import { toChecksumAddress } from "@theqrl/web3-utils";
import { TransactionFactory } from "./node_modules/@theqrl/web3-qrl-accounts/lib/esm/tx/transactionFactory.js";

export const CHAIN_ID = 36530;
const WEI = 10n ** 18n;
const ONE_GWEI = 1_000_000_000n;

export function hexBody(raw) {
  if (typeof raw !== "string") return null;
  const token = raw.trim();
  let body = "";
  if (token.length >= 3 && (token.slice(0, 3).toLowerCase() === "jan" || token.slice(0, 3).toLowerCase() === "kal")) {
    body = token.slice(3);
  } else if (token[0] === "Q" || token[0] === "q") body = token.slice(1);
  else if (token.length >= 2 && token.slice(0, 2).toLowerCase() === "0x") body = token.slice(2);
  else return null;
  if (!/^[0-9a-fA-F]{40}$/.test(body)) return null;
  return body;
}

export function toQ(raw) {
  const body = hexBody(raw);
  if (!body) return null;
  return toChecksumAddress("Q" + body);
}

export function kalFrom(raw) {
  const q = toQ(raw);
  if (!q) return null;
  return "JAN" + q.slice(1);
}

export function createAccount() {
  const account = create();
  return { address: account.address, seed: account.seed };
}

export function openSeed(seed) {
  const account = seedToAccount(seed);
  return { address: account.address, seed: account.seed };
}

export async function openKeystore(keystore, password) {
  const account = await decrypt(keystore, password);
  return { address: account.address, seed: account.seed };
}

async function rpc(rpcUrl, method, params) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const payload = await response.json();
  if (payload.error) {
    const message = payload.error.message || "The node rejected that.";
    const error = new Error(message);
    error.rejected = true;
    throw error;
  }
  return payload.result;
}

function hex(value) {
  return "0x" + BigInt(value).toString(16);
}

// Signs a type-2 transfer and submits it. Returns the transaction hash.
export async function signAndSend({ seed, to, valueWei, rpcUrl }) {
  const destination = toQ(to);
  if (!destination) throw new Error("That is not a Janus address.");
  const account = seedToAccount(seed);
  const chain = await rpc(rpcUrl, "qrl_chainId", []);
  if (BigInt(chain) !== BigInt(CHAIN_ID)) {
    throw new Error("The node chain id is not 36530. Nothing was signed.");
  }
  const nonce = await rpc(rpcUrl, "qrl_getTransactionCount", [account.address, "pending"]);
  const gasPrice = BigInt(await rpc(rpcUrl, "qrl_gasPrice", []));
  let tip = ONE_GWEI;
  try {
    tip = BigInt(await rpc(rpcUrl, "qrl_maxPriorityFeePerGas", []));
  } catch {
    tip = gasPrice > 0n ? gasPrice : ONE_GWEI;
  }
  if (tip <= 0n) tip = ONE_GWEI;
  let maxFee = gasPrice + tip;
  if (maxFee < tip) maxFee = tip;
  if (maxFee <= 0n) maxFee = ONE_GWEI * 2n;
  const estimate = await rpc(rpcUrl, "qrl_estimateGas", [
    {
      from: account.address,
      to: destination,
      value: hex(valueWei),
    },
  ]);
  const gasLimit = (BigInt(estimate) * 12n) / 10n;
  if (gasLimit <= 0n) throw new Error("The node did not return a gas limit.");
  const tx = TransactionFactory.fromTxData({
    type: "0x2",
    chainId: CHAIN_ID,
    nonce: BigInt(nonce),
    maxPriorityFeePerGas: hex(tip),
    maxFeePerGas: hex(maxFee),
    gasLimit: hex(gasLimit),
    to: destination,
    value: hex(valueWei),
    data: "0x",
  });
  const signed = await signTransaction(tx, account.seed);
  try {
    return await rpc(rpcUrl, "qrl_sendRawTransaction", [signed.rawTransaction]);
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    const wrapped = new Error(message);
    wrapped.stage = error && error.rejected ? "rejected" : "unknown";
    throw wrapped;
  }
}

export function janusToWei(whole) {
  return BigInt(whole) * WEI;
}
