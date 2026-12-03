// Browser spending account. The seed and passphrase stay in this tab.

import { create, decrypt, seedToAccount, signTransaction } from "@theqrl/web3-qrl-accounts";
import { isHexSeed, seedFromPhrase, wordsForSeed } from "./phrase.mjs";
import { toChecksumAddress } from "@theqrl/web3-utils";
import { TransactionFactory } from "./node_modules/@theqrl/web3-qrl-accounts/lib/esm/tx/transactionFactory.js";

const CHAIN_ID = 36530;
const WEI = 10n ** 18n;
const ONE_GWEI = 1000000000n;
const KEYSTORE = { kdf: "argon2id", m: 16384, t: 3, p: 1, dklen: 32 };

let account = null;
let balanceWei = 0n;
let pendingFile = null;

function hexBody(raw) {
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

function toQ(raw) {
  const body = hexBody(raw);
  if (!body) return null;
  return toChecksumAddress("Q" + body);
}

function kalFrom(raw) {
  const q = toQ(raw);
  return q ? "JAN" + q.slice(1) : "";
}

function formatJanus(wei) {
  const value = BigInt(wei);
  const whole = value / WEI;
  const frac = (value % WEI).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? whole.toString() + "." + frac : whole.toString();
}

function parseJanus(text) {
  const cleaned = String(text || "").trim();
  if (!/^\d+(\.\d{1,18})?$/.test(cleaned)) {
    throw new Error("Enter an amount like 1 or 0.5.");
  }
  const parts = cleaned.split(".");
  const frac = (parts[1] || "").padEnd(18, "0");
  const wei = BigInt(parts[0]) * WEI + BigInt(frac || "0");
  if (wei <= 0n) throw new Error("Enter an amount greater than zero.");
  return wei;
}

function parseAmount(text) {
  const cleaned = String(text || "").trim();
  if (cleaned === "" || cleaned === "0" || cleaned === "0.0") return 0n;
  return parseJanus(cleaned);
}

function cleanHexData(raw, emptyMessage) {
  let text = String(raw || "").trim();
  if (!text) throw new Error(emptyMessage);
  if (text.slice(0, 2).toLowerCase() !== "0x") text = "0x" + text;
  const body = text.slice(2);
  if (!body || !/^[0-9a-fA-F]+$/.test(body) || body.length % 2 !== 0) {
    throw new Error("Use an even number of hex characters after 0x.");
  }
  if (body.length > 48000) {
    throw new Error("That data is too large for a public transaction. Keep it under 24,000 bytes.");
  }
  return "0x" + body.toLowerCase();
}

function hex(value) {
  return "0x" + BigInt(value).toString(16);
}

function shortHash(value) {
  const text = String(value || "");
  if (text.length < 16) return text;
  return text.slice(0, 8) + "…" + text.slice(-6);
}

function passphraseError(pass, confirm) {
  if (pass.length < 8 || !/[A-Za-z]/.test(pass) || !/[0-9]/.test(pass)) {
    return "Use at least 8 characters, with 1 letter and 1 number.";
  }
  if (confirm !== undefined && pass !== confirm) {
    return "The two passphrases do not match.";
  }
  return "";
}

function pause() {
  return new Promise((resolve) => setTimeout(resolve, 40));
}

async function rpc(method, params) {
  const response = await fetch("/api/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, params }),
  });
  const payload = await response.json();
  if (!payload.ok) throw new Error(payload.error || "The node did not answer.");
  return payload.result;
}

function note(text, bad) {
  const el = document.querySelector("[data-wallet-note]");
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
  el.classList.toggle("bad", Boolean(bad));
}

function showView(name) {
  document.querySelectorAll("[data-wallet-view]").forEach((view) => {
    view.hidden = view.getAttribute("data-wallet-view") !== name;
  });
  document.querySelectorAll("[data-wallet-nav]").forEach((button) => {
    button.setAttribute("aria-selected", button.getAttribute("data-wallet-nav") === name ? "true" : "false");
  });
  if (name === "main") showPanel("send");
}

function showOpenMethod(name) {
  document.querySelectorAll("[data-open-tab]").forEach((button) => {
    button.setAttribute("aria-selected", button.getAttribute("data-open-tab") === name ? "true" : "false");
  });
  document.querySelectorAll("[data-open-panel]").forEach((panel) => {
    panel.hidden = panel.getAttribute("data-open-panel") !== name;
  });
}

function showPanel(name) {
  document.querySelectorAll("[data-wallet-tab]").forEach((button) => {
    button.setAttribute("aria-selected", button.getAttribute("data-wallet-tab") === name ? "true" : "false");
  });
  document.querySelectorAll("[data-wallet-panel]").forEach((panel) => {
    panel.hidden = panel.getAttribute("data-wallet-panel") !== name;
  });
  if (name === "activity") loadActivity();
  if (name === "private") {
    const next = document.querySelector("[data-wallet-private-next]");
    if (next && !next.value && account) next.value = kalFrom(account.address);
    loadPool().catch((error) => note(error.message || "The private pool did not load.", true));
  }
}

function downloadWallet(keystore) {
  const blob = new Blob([JSON.stringify(keystore, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "janus-wallet.json";
  link.click();
  URL.revokeObjectURL(link.href);
}

async function feeQuoteFor(destination, value, data) {
  const gasPrice = BigInt(await rpc("qrl_gasPrice", []));
  let tip = ONE_GWEI;
  try {
    tip = BigInt(await rpc("qrl_maxPriorityFeePerGas", []));
  } catch {
    tip = gasPrice > 0n ? gasPrice : ONE_GWEI;
  }
  if (tip <= 0n) tip = ONE_GWEI;
  let maxFee = gasPrice + tip;
  if (maxFee < tip) maxFee = tip;
  if (maxFee <= 0n) maxFee = ONE_GWEI * 2n;
  const guess = { from: account.address, value: hex(value), data: data || "0x" };
  if (destination) guess.to = destination;
  const estimate = await rpc("qrl_estimateGas", [guess]);
  const gasLimit = (BigInt(estimate) * 12n) / 10n;
  return { tip, maxFee, gasLimit, fee: gasLimit * maxFee };
}

async function feeQuote(value) {
  const destination = toQ(document.querySelector("[data-wallet-to]")?.value || "") || account.address;
  return feeQuoteFor(destination, value, "0x");
}

async function showWords(seedEl, phraseEl, seed) {
  if (seedEl) seedEl.textContent = seed;
  if (!phraseEl) return;
  phraseEl.textContent = "Writing the word list.";
  try {
    phraseEl.textContent = await wordsForSeed(seed);
  } catch {
    phraseEl.textContent = "The word list could not be written.";
  }
}

function showAccount() {
  const side = document.querySelector("[data-wallet-side-open]");
  const address = document.querySelector("[data-wallet-address]");
  const receive = document.querySelector("[data-wallet-receive]");
  const seed = document.querySelector("[data-wallet-seed]");
  const phrase = document.querySelector("[data-wallet-phrase]");
  const explorer = document.querySelector("[data-wallet-explorer]");
  if (!account || !address || !seed) return;
  if (side) side.hidden = false;
  const shown = kalFrom(account.address);
  address.textContent = shown;
  if (receive) receive.textContent = shown;
  showWords(seed, phrase, account.seed);
  if (explorer) explorer.href = "/address?a=" + encodeURIComponent(shown);
  depositOpened = "";
  showView("main");
  refreshBalance();
  refreshDeposit();
}

const STAKE_WEI = 40000n * WEI;
const RESERVE_WEI = 20n * WEI;
let depositOpened = "";

function applicationSentence(status) {
  if (status === "approved" || status === "paid") return "";
  if (status === "rejected") return "Rejected. This address cannot deposit.";
  if (status === "pending") return "Waiting for a yes or no. The deposit stays closed.";
  return "This address has no application yet. Start at Apply.";
}

async function refreshDeposit() {
  const status = document.querySelector("[data-wallet-deposit-status]");
  const button = document.querySelector("[data-wallet-deposit]");
  const banner = document.querySelector("[data-wallet-application]");
  const actions = document.querySelector("[data-wallet-deposit-actions]");
  if (!status || !account) return;
  if (button) button.disabled = true;
  if (actions) actions.hidden = true;
  try {
    const response = await fetch("/api/application?address=" + encodeURIComponent(kalFrom(account.address)));
    const payload = await response.json();
    const application = payload.application;
    const deposit = payload.deposit || {};
    const allowed = application && (application.status === "approved" || application.status === "paid");
    const closed = applicationSentence(application ? application.status : "");
    if (banner) {
      banner.hidden = false;
      banner.textContent = allowed
        ? "Approved. Deposit sends 40,000 JANUS from this account. Leave at least 20 JANUS in the wallet."
        : closed;
    }
    if (!allowed) {
      status.textContent = closed;
      return;
    }
    if (!deposit.ready) {
      status.textContent = deposit.reason || "The deposit contract is not ready on this explorer.";
      return;
    }
    let balance = balanceWei;
    try {
      balance = BigInt(await rpc("qrl_getBalance", [account.address, "latest"]));
      balanceWei = balance;
    } catch (error) {
      status.textContent = "Approved. The balance could not be read, so the deposit stays closed.";
      return;
    }
    if (depositOpened !== account.address) {
      depositOpened = account.address;
      showPanel("deposit");
    }
    if (balance < STAKE_WEI + RESERVE_WEI) {
      status.textContent = "Approved. This account has " + formatJanus(balance) + " JANUS. Deposit needs 40,000, and at least 20 must stay in the wallet, so the button opens at 40,020.";
      return;
    }
    status.textContent = "Approved. Deposit sends 40,000 JANUS to " + deposit.address + ". At least 20 JANUS stays in this wallet.";
    if (actions) actions.hidden = false;
    if (button) button.disabled = false;
  } catch (error) {
    status.textContent = error.message || "The application status did not load.";
    if (banner) {
      banner.hidden = false;
      banner.textContent = status.textContent;
    }
  }
}

async function refreshBalance() {
  const el = document.querySelector("[data-wallet-balance]");
  if (!el || !account) return;
  try {
    const chain = await rpc("qrl_chainId", []);
    if (BigInt(chain) !== BigInt(CHAIN_ID)) {
      note("This page only signs for chain 36530.", true);
      return;
    }
    const balance = await rpc("qrl_getBalance", [account.address, "latest"]);
    balanceWei = BigInt(balance);
    el.textContent = formatJanus(balanceWei) + " JANUS";
  } catch (error) {
    el.textContent = "Balance unavailable";
    note(error.message, true);
  }
}

async function loadActivity() {
  const box = document.querySelector("[data-wallet-activity]");
  if (!box || !account) return;
  box.textContent = "Loading transfers.";
  try {
    const response = await fetch("/api/address?a=" + encodeURIComponent(kalFrom(account.address)));
    const payload = await response.json();
    const rows = payload.account && payload.account.transactions ? payload.account.transactions : [];
    if (!payload.ok || rows.length === 0) {
      box.textContent = "No transfers stored yet. A new transfer appears after the explorer stores its block.";
      return;
    }
    const list = document.createElement("ul");
    list.className = "tx-list";
    rows.forEach((tx) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = "/tx?hash=" + encodeURIComponent(tx.hash);
      const mine = (tx.from || "").toLowerCase() === kalFrom(account.address).toLowerCase();
      link.textContent = (mine ? "Sent " : "Received ") + tx.value + " JANUS · block " + tx.blockNumber + " · " + shortHash(tx.hash);
      item.appendChild(link);
      list.appendChild(item);
    });
    box.replaceChildren(list);
  } catch {
    box.textContent = "Transfers are unavailable right now.";
  }
}

function remember(next) {
  account = next;
  pendingFile = null;
  showAccount();
  note("This tab holds the seed until you close it or refresh.", false);
}

function showReady(keystore) {
  pendingFile = keystore;
  const shown = kalFrom(account.address);
  const address = document.querySelector("[data-wallet-ready-address]");
  const seed = document.querySelector("[data-wallet-ready-seed]");
  const phrase = document.querySelector("[data-wallet-ready-phrase]");
  const side = document.querySelector("[data-wallet-side-open]");
  if (address) address.textContent = shown;
  showWords(seed, phrase, account.seed);
  if (side) side.hidden = false;
  showView("ready");
  note("Download the wallet file. Write down the seed or the 36-word list. Either one opens this wallet. Refreshing forgets both.", false);
}

document.querySelector("[data-wallet-create-form]")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const passEl = document.querySelector("[data-wallet-create-pass]");
  const confirmEl = document.querySelector("[data-wallet-create-confirm]");
  const button = document.querySelector("[data-wallet-create]");
  const pass = passEl ? passEl.value : "";
  const confirm = confirmEl ? confirmEl.value : "";
  const problem = passphraseError(pass, confirm);
  if (problem) {
    note(problem, true);
    return;
  }
  if (button) button.disabled = true;
  note("Creating the account and encrypting the wallet file.", false);
  await pause();
  try {
    const next = create();
    const keystore = await next.encrypt(pass, KEYSTORE);
    account = next;
    if (passEl) passEl.value = "";
    if (confirmEl) confirmEl.value = "";
    showReady(keystore);
  } catch (error) {
    note(error.message || "The wallet could not be created.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

document.querySelector("[data-wallet-download-ready]")?.addEventListener("click", () => {
  if (!pendingFile) {
    note("Create the wallet again. This tab no longer has the encrypted file.", true);
    return;
  }
  downloadWallet(pendingFile);
  note("Wallet file downloaded. Keep the recovery seed as well.", false);
});

document.querySelector("[data-wallet-use]")?.addEventListener("click", () => {
  if (!account) return;
  showAccount();
});

document.querySelectorAll("[data-wallet-nav]").forEach((button) => {
  button.addEventListener("click", () => {
    const name = button.getAttribute("data-wallet-nav");
    if ((name === "save" || name === "main") && !account) {
      note("Create or open a wallet first.", true);
      return;
    }
    showView(name);
  });
});

document.querySelectorAll("[data-open-tab]").forEach((button) => {
  button.addEventListener("click", () => showOpenMethod(button.getAttribute("data-open-tab")));
});

document.querySelector("[data-wallet-file]")?.addEventListener("change", (event) => {
  const file = event.target.files && event.target.files[0];
  const label = document.querySelector("[data-wallet-file-name]");
  if (label) label.textContent = file ? file.name : "No file chosen";
});

document.querySelector("[data-wallet-unlock]")?.addEventListener("click", async () => {
  const input = document.querySelector("[data-wallet-file]");
  const passEl = document.querySelector("[data-wallet-open-pass]");
  const file = input && input.files ? input.files[0] : null;
  const pass = passEl ? passEl.value : "";
  if (!file) {
    note("Choose a wallet file.", true);
    return;
  }
  if (!pass) {
    note("Enter the passphrase for this wallet file.", true);
    return;
  }
  const button = document.querySelector("[data-wallet-unlock]");
  if (button) button.disabled = true;
  note("Unlocking the wallet file.", false);
  await pause();
  try {
    const text = await file.text();
    const next = await decrypt(text, pass);
    if (passEl) passEl.value = "";
    remember(next);
  } catch {
    note("That passphrase did not open this wallet file.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

document.querySelector("[data-wallet-import]")?.addEventListener("click", async () => {
  const input = document.querySelector("[data-wallet-import-seed]");
  const text = input ? input.value.trim() : "";
  if (!text) {
    note("Paste the recovery seed or the 36-word list.", true);
    return;
  }
  try {
    const seed = isHexSeed(text) ? text : await seedFromPhrase(text);
    remember(seedToAccount(seed));
    if (input) input.value = "";
  } catch (error) {
    note(error.message || "That did not open an account.", true);
  }
});

document.querySelector("[data-wallet-save-form]")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!account) {
    note("Create or open a wallet first.", true);
    return;
  }
  const passEl = document.querySelector("[data-wallet-save-pass]");
  const confirmEl = document.querySelector("[data-wallet-save-confirm]");
  const pass = passEl ? passEl.value : "";
  const confirm = confirmEl ? confirmEl.value : "";
  const problem = passphraseError(pass, confirm);
  if (problem) {
    note(problem, true);
    return;
  }
  const button = event.submitter;
  if (button) button.disabled = true;
  note("Encrypting the wallet file.", false);
  await pause();
  try {
    const keystore = await account.encrypt(pass, KEYSTORE);
    if (passEl) passEl.value = "";
    if (confirmEl) confirmEl.value = "";
    downloadWallet(keystore);
    note("Wallet file downloaded.", false);
  } catch (error) {
    note(error.message || "The wallet file could not be encrypted.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

document.querySelectorAll("[data-wallet-tab]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!account) return;
    const name = button.getAttribute("data-wallet-tab");
    showView("main");
    showPanel(name);
    if (name === "deposit") refreshDeposit();
  });
});

let compileWorker = null;
let compileTimer = 0;
let compileSeq = 0;

function compileNote(text, bad) {
  const el = document.querySelector("[data-wallet-compile-status]");
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
  el.classList.toggle("bad", Boolean(bad));
}

function stopCompile() {
  if (compileTimer) clearTimeout(compileTimer);
  compileTimer = 0;
  if (compileWorker) {
    compileWorker.terminate();
    compileWorker = null;
  }
}

function useBytecode(bytecode) {
  const field = document.querySelector("[data-wallet-bytecode]");
  if (field) field.value = bytecode;
  showPanel("contract");
  note("Bytecode is ready to publish.", false);
}

function paintContracts(contracts) {
  const box = document.querySelector("[data-wallet-compile-out]");
  if (!box) return;
  box.replaceChildren();
  box.hidden = false;
  for (const item of contracts) {
    const row = document.createElement("div");
    row.className = "stack";
    const label = document.createElement("p");
    label.className = "empty";
    if (item.constructorArgs > 0) {
      label.textContent = item.name + " has a constructor that takes arguments. This page can publish a constructor that takes none.";
      row.append(label);
    } else {
      label.textContent = item.name;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn solid";
      button.textContent = contracts.length === 1 ? "Use this bytecode" : "Use " + item.name;
      button.addEventListener("click", () => useBytecode(item.bytecode));
      row.append(label, button);
    }
    box.append(row);
  }
}

document.querySelector("[data-wallet-compile]")?.addEventListener("click", () => {
  if (!account) {
    note("Create or open a wallet first.", true);
    return;
  }
  const source = document.querySelector("[data-wallet-source]")?.value || "";
  const button = document.querySelector("[data-wallet-compile]");
  const box = document.querySelector("[data-wallet-compile-out]");
  stopCompile();
  if (box) {
    box.replaceChildren();
    box.hidden = true;
  }
  const id = ++compileSeq;
  let worker;
  try {
    worker = new Worker("/js/compile-worker.js");
  } catch {
    compileNote("The compiler did not start.", true);
    return;
  }
  compileWorker = worker;
  if (button) button.disabled = true;
  compileNote("Compiling.", false);
  compileTimer = setTimeout(() => {
    if (compileSeq !== id) return;
    stopCompile();
    if (button) button.disabled = false;
    compileNote("The compiler took too long. Try a smaller contract.", true);
  }, 60000);
  worker.onmessage = (event) => {
    const body = event.data || {};
    if (body.id !== id || compileSeq !== id) return;
    stopCompile();
    if (button) button.disabled = false;
    if (!body.ok) {
      compileNote((body.errors && body.errors.length ? body.errors : ["The compiler reported an error."]).join("\n"), true);
      return;
    }
    compileNote("Compiled with Solidity 0.8.26.", false);
    paintContracts(body.contracts || []);
  };
  worker.onerror = () => {
    if (compileSeq !== id) return;
    stopCompile();
    if (button) button.disabled = false;
    compileNote("The compiler did not run.", true);
  };
  worker.postMessage({ id, source });
});

function rememberTx(hash) {
  const activity = document.querySelector("[data-wallet-activity]");
  if (!activity) return;
  const link = document.createElement("a");
  link.href = "/tx?hash=" + encodeURIComponent(hash);
  link.textContent = "Open the transaction";
  activity.prepend(link);
}

async function submitSigned(to, value, data) {
  const chain = await rpc("qrl_chainId", []);
  if (BigInt(chain) !== BigInt(CHAIN_ID)) throw new Error("This page only signs for chain 36530.");
  const quote = await feeQuoteFor(to, value, data);
  note("Signing in this tab. Network fee up to " + formatJanus(quote.fee) + " JANUS.", false);
  const nonce = await rpc("qrl_getTransactionCount", [account.address, "pending"]);
  const fields = {
    type: "0x2",
    chainId: CHAIN_ID,
    nonce: BigInt(nonce),
    maxPriorityFeePerGas: hex(quote.tip),
    maxFeePerGas: hex(quote.maxFee),
    gasLimit: hex(quote.gasLimit),
    value: hex(value),
    data: data || "0x",
  };
  if (to) fields.to = to;
  const tx = TransactionFactory.fromTxData(fields);
  const signed = await signTransaction(tx, account.seed);
  if (String(signed.rawTransaction || "").length > 520000) {
    throw new Error("That transaction is too large to send from this page.");
  }
  return rpc("qrl_sendRawTransaction", [signed.rawTransaction]);
}

async function receiptFor(hash) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      const receipt = await rpc("qrl_getTransactionReceipt", [hash]);
      if (receipt) return receipt;
    } catch {
      return null;
    }
  }
  return null;
}

document.querySelector("[data-wallet-publish]")?.addEventListener("click", async () => {
  if (!account) {
    note("Create or open a wallet first.", true);
    return;
  }
  const button = document.querySelector("[data-wallet-publish]");
  try {
    const data = cleanHexData(document.querySelector("[data-wallet-bytecode]")?.value, "Paste the bytecode, starting with 0x.");
    const value = parseAmount(document.querySelector("[data-wallet-contract-value]")?.value);
    if (button) button.disabled = true;
    const hash = await submitSigned(null, value, data);
    rememberTx(hash);
    note("Published. Transaction " + hash + ". The contract address appears on that page once the node has a receipt.", false);
    const receipt = await receiptFor(hash);
    const created = receipt && (receipt.contractAddress || receipt.contract_address);
    if (receipt && (receipt.status === "0x0" || receipt.status === "0x00")) {
      note("The node did not create the contract. Transaction " + hash, true);
    } else if (created) {
      note("Contract " + (kalFrom(created) || created) + ". Transaction " + hash, false);
    }
    refreshBalance();
  } catch (error) {
    note(error.message || "The contract was not published.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

document.querySelector("[data-wallet-read]")?.addEventListener("click", async () => {
  if (!account) {
    note("Create or open a wallet first.", true);
    return;
  }
  const result = document.querySelector("[data-wallet-call-result]");
  const button = document.querySelector("[data-wallet-read]");
  try {
    const destination = toQ(document.querySelector("[data-wallet-call-to]")?.value || "");
    if (!destination) throw new Error("Enter the contract's JAN address.");
    const data = cleanHexData(document.querySelector("[data-wallet-call-data]")?.value || "0x", "Paste the call data, starting with 0x.");
    if (button) button.disabled = true;
    const answer = await rpc("qrl_call", [{ from: account.address, to: destination, data }, "latest"]);
    if (result) {
      result.hidden = false;
      result.textContent = "Result " + (answer || "0x");
    }
    note("Read complete. No signature was spent.", false);
  } catch (error) {
    note(error.message || "The contract did not answer.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

document.querySelector("[data-wallet-call]")?.addEventListener("click", async () => {
  if (!account) {
    note("Create or open a wallet first.", true);
    return;
  }
  const button = document.querySelector("[data-wallet-call]");
  try {
    const destination = toQ(document.querySelector("[data-wallet-call-to]")?.value || "");
    if (!destination) throw new Error("Enter the contract's JAN address.");
    const data = cleanHexData(document.querySelector("[data-wallet-call-data]")?.value || "0x", "Paste the call data, starting with 0x.");
    const value = parseAmount(document.querySelector("[data-wallet-call-value]")?.value);
    if (button) button.disabled = true;
    const hash = await submitSigned(destination, value, data);
    rememberTx(hash);
    note("Call sent. Transaction " + hash, false);
    refreshBalance();
  } catch (error) {
    note(error.message || "The call did not go through.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

document.querySelector("[data-wallet-deposit]")?.addEventListener("click", async () => {
  if (!account) {
    note("Create or open a wallet first.", true);
    return;
  }
  const button = document.querySelector("[data-wallet-deposit]");
  try {
    if (button) button.disabled = true;
      const prepared = await fetch("/api/deposit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: kalFrom(account.address) }),
    });
    const deposit = await prepared.json();
    if (!deposit.ok) throw new Error(deposit.error || "The deposit is not ready.");
    const destination = toQ(deposit.to);
    if (!destination) throw new Error("The deposit contract is not a JAN address.");
    const value = BigInt(deposit.valueWei);
    const chain = await rpc("qrl_chainId", []);
    if (BigInt(chain) !== BigInt(CHAIN_ID)) throw new Error("This page only signs for chain 36530.");
    balanceWei = BigInt(await rpc("qrl_getBalance", [account.address, "latest"]));
    if (balanceWei < value + RESERVE_WEI) {
      throw new Error("Leave at least 20 JANUS in this wallet. This account needs 40,020 JANUS before it can deposit 40,000.");
    }
    const quote = await feeQuoteFor(destination, value, deposit.data);
    if (balanceWei < value + quote.fee + RESERVE_WEI) {
      throw new Error("The network fee would leave less than 20 JANUS. Add a little more to this wallet and try again.");
    }
    note("Signing the deposit in this tab. Network fee up to " + formatJanus(quote.fee) + " JANUS.", false);
    const nonce = await rpc("qrl_getTransactionCount", [account.address, "pending"]);
    const tx = TransactionFactory.fromTxData({
      type: "0x2",
      chainId: CHAIN_ID,
      nonce: BigInt(nonce),
      maxPriorityFeePerGas: hex(quote.tip),
      maxFeePerGas: hex(quote.maxFee),
      gasLimit: hex(quote.gasLimit),
      to: destination,
      value: hex(value),
      data: deposit.data,
    });
    const signed = await signTransaction(tx, account.seed);
    const hash = await rpc("qrl_sendRawTransaction", [signed.rawTransaction]);
    note("Deposit sent. Transaction " + hash, false);
    refreshBalance();
  } catch (error) {
    note(error.message || "The deposit did not go through.", true);
    if (button) button.disabled = false;
  }
});

document.querySelectorAll("[data-wallet-copy]").forEach((button) => {
  button.addEventListener("click", async () => {
    if (!account) return;
    try {
      await navigator.clipboard.writeText(kalFrom(account.address));
      note("Address copied.", false);
    } catch {
      note("Copy the address from the page.", true);
    }
  });
});

document.querySelector("[data-wallet-forget]")?.addEventListener("click", () => {
  account = null;
  pendingFile = null;
  balanceWei = 0n;
  const side = document.querySelector("[data-wallet-side-open]");
  if (side) side.hidden = true;
  showView("open");
  note("This tab forgot the seed. Open the wallet file or the recovery seed to use it again.", false);
});

document.querySelector("[data-wallet-refresh]")?.addEventListener("click", () => {
  refreshBalance();
  loadActivity();
});

document.querySelector("[data-wallet-max]")?.addEventListener("click", async () => {
  if (!account) return;
  const amount = document.querySelector("[data-wallet-amount]");
  try {
    await refreshBalance();
    const quote = await feeQuote(1n);
    const spendable = balanceWei > quote.fee ? balanceWei - quote.fee : 0n;
    if (amount) amount.value = formatJanus(spendable);
    note("Left " + formatJanus(quote.fee) + " JANUS for the network fee.", false);
  } catch (error) {
    note(error.message || "The fee could not be estimated.", true);
  }
});

document.querySelector("[data-wallet-send]")?.addEventListener("click", async () => {
  if (!account) {
    note("Create or open a wallet first.", true);
    return;
  }
  const to = document.querySelector("[data-wallet-to]")?.value || "";
  const amount = document.querySelector("[data-wallet-amount]")?.value || "";
  const button = document.querySelector("[data-wallet-send]");
  try {
    const destination = toQ(to);
    if (!destination) throw new Error("Enter a JAN address.");
    const value = parseJanus(amount);
    const chain = await rpc("qrl_chainId", []);
    if (BigInt(chain) !== BigInt(CHAIN_ID)) throw new Error("This page only signs for chain 36530.");
    if (button) button.disabled = true;
      const quote = await feeQuote(value);
    note("Signing in this tab. Network fee up to " + formatJanus(quote.fee) + " JANUS.", false);
    const nonce = await rpc("qrl_getTransactionCount", [account.address, "pending"]);
    const tx = TransactionFactory.fromTxData({
      type: "0x2",
      chainId: CHAIN_ID,
      nonce: BigInt(nonce),
      maxPriorityFeePerGas: hex(quote.tip),
      maxFeePerGas: hex(quote.maxFee),
      gasLimit: hex(quote.gasLimit),
      to: destination,
      value: hex(value),
      data: "0x",
    });
    const signed = await signTransaction(tx, account.seed);
    const hash = await rpc("qrl_sendRawTransaction", [signed.rawTransaction]);
    note("Sent " + formatJanus(value) + " JANUS. Transaction " + hash, false);
    const activity = document.querySelector("[data-wallet-activity]");
    if (activity) {
      const link = document.createElement("a");
      link.href = "/tx?hash=" + encodeURIComponent(hash);
      link.textContent = "Open the transaction";
      activity.prepend(link);
    }
    refreshBalance();
  } catch (error) {
    note(error.message || "The send did not go through.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

const UNIT = 1000000000000000n;
const FIELD_P = 18446744069414584321n;
const NOTE_LIMIT = 16777216n;
let poolSpec = null;
let proofWorker = null;
let proofSeq = 0;

function word(value) {
  return BigInt(value).toString(16).padStart(64, "0");
}

function encodeShield(selector, commitment) {
  return "0x" + selector + word(commitment);
}

function encodeProof(selector, packed, addressBody) {
  const body = String(packed || "").replace(/^0x/i, "");
  const length = body.length / 2;
  const padded = body.padEnd(Math.ceil(body.length / 64) * 64, "0");
  if (addressBody) return "0x" + selector + word(0x40) + word(BigInt("0x" + addressBody)) + word(length) + padded;
  return "0x" + selector + word(0x20) + word(length) + padded;
}

function randomField() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) + BigInt(byte);
  return value >= FIELD_P ? value - FIELD_P : value;
}

function fieldHex(value) {
  return BigInt(value).toString(16).padStart(16, "0");
}

function exportNote(item) {
  return "janus1" + fieldHex(item.spend) + fieldHex(item.rho) + fieldHex(item.value);
}

function parseNoteCode(code) {
  const text = String(code || "").trim().toLowerCase();
  if (!/^janus1[0-9a-f]{48}$/.test(text)) throw new Error("That note code is not valid.");
  const body = text.slice(6);
  return {
    spend: BigInt("0x" + body.slice(0, 16)).toString(),
    rho: BigInt("0x" + body.slice(16, 32)).toString(),
    value: BigInt("0x" + body.slice(32, 48)).toString(),
  };
}

function noteStoreKey() {
  return "janus-notes-" + hexBody(account.address);
}

async function noteKey() {
  const seed = String(account.seed || "");
  const body = seed.slice(0, 2).toLowerCase() === "0x" ? seed.slice(2) : seed;
  const raw = new Uint8Array(body.length / 2);
  for (let i = 0; i < raw.length; i += 1) raw[i] = Number.parseInt(body.slice(i * 2, i * 2 + 2), 16);
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function loadNotes() {
  if (!account) return [];
  const saved = localStorage.getItem(noteStoreKey());
  if (!saved) return [];
  try {
    const packed = Uint8Array.from(atob(saved), (char) => char.charCodeAt(0));
    const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: packed.slice(0, 12) }, await noteKey(), packed.slice(12));
    const notes = JSON.parse(new TextDecoder().decode(clear));
    return Array.isArray(notes) ? notes : [];
  } catch {
    return [];
  }
}

async function saveNotes(notes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await noteKey(),
    new TextEncoder().encode(JSON.stringify(notes)),
  ));
  const packed = new Uint8Array(iv.length + cipher.length);
  packed.set(iv);
  packed.set(cipher, iv.length);
  let text = "";
  for (const byte of packed) text += String.fromCharCode(byte);
  localStorage.setItem(noteStoreKey(), btoa(text));
}

async function paintNotes() {
  const notes = await loadNotes();
  const label = document.querySelector("[data-wallet-notes]");
  const pick = document.querySelector("[data-wallet-note-pick]");
  if (label) {
    if (!notes.length) label.textContent = "No private notes in this browser.";
    else {
      const total = notes.reduce((sum, item) => sum + BigInt(item.value), 0n);
      label.textContent = notes.length + (notes.length === 1 ? " note, " : " notes, ") + formatJanus(total * UNIT) + " JANUS in this browser.";
    }
  }
  if (!pick) return;
  pick.replaceChildren();
  notes.forEach((item, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = formatJanus(BigInt(item.value) * UNIT) + " JANUS";
    pick.append(option);
  });
}

function proofJob(payload) {
  if (!proofWorker) proofWorker = new Worker("/js/privacy.js");
  const id = ++proofSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      proofWorker.terminate();
      proofWorker = null;
      reject(new Error("The proof took too long."));
    }, 120000);
    const onMessage = (event) => {
      if (!event.data || event.data.id !== id) return;
      clearTimeout(timer);
      proofWorker.removeEventListener("message", onMessage);
      if (!event.data.ok) reject(new Error(event.data.error || "The proof did not build."));
      else resolve(event.data);
    };
    proofWorker.addEventListener("message", onMessage);
    proofWorker.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("The proof program did not start."));
    }, { once: true });
    proofWorker.postMessage({ ...payload, id });
  });
}

async function loadPool() {
  const response = await fetch("/api/pool");
  const payload = await response.json();
  if (!payload.ok) throw new Error(payload.error || "The private pool is not available.");
  poolSpec = payload;
  const status = document.querySelector("[data-wallet-pool-status]");
  const publish = document.querySelector("[data-wallet-pool-publish]");
  const ready = document.querySelector("[data-wallet-private-ready]");
  if (status) {
    status.textContent = payload.ready
      ? "Private pool " + payload.address
      : "The private pool is not on the chain yet. Publishing it costs a normal network fee.";
  }
  if (publish) publish.hidden = Boolean(payload.ready);
  if (ready) ready.hidden = !payload.ready;
  if (payload.ready) await paintNotes();
}

function unitsFromAmount() {
  const wei = parseJanus(document.querySelector("[data-wallet-private-amount]")?.value || "");
  if (wei % UNIT !== 0n) throw new Error("Use steps of 0.001 JANUS.");
  const units = wei / UNIT;
  if (units <= 0n || units >= NOTE_LIMIT) throw new Error("That amount does not fit a private note. The largest is 16,777.215 JANUS.");
  return units;
}

function decodeTree(data) {
  const body = String(data || "0x").replace(/^0x/i, "");
  if (body.length < 256 * 64) throw new Error("The pool did not return its notes.");
  const leaves = [];
  for (let i = 0; i < 256; i += 1) leaves.push(BigInt("0x" + body.slice(i * 64, (i + 1) * 64)));
  return leaves;
}

async function readTree() {
  const answer = await rpc("qrl_call", [{
    from: account.address,
    to: toQ(poolSpec.address),
    data: "0x" + poolSpec.tree,
  }, "latest"]);
  return decodeTree(answer);
}

async function commitmentFor(item) {
  const built = await proofJob({
    op: "commitment",
    spend: item.spend,
    rho: item.rho,
    value: item.value,
  });
  return BigInt(built.commitment);
}

function findLeaf(leaves, commitment) {
  const index = leaves.findIndex((leaf) => leaf === commitment);
  if (index < 0) throw new Error("That note is not in the pool.");
  return index;
}

async function waitReceipt(hash) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      const receipt = await rpc("qrl_getTransactionReceipt", [hash]);
      if (receipt) return receipt;
    } catch {
      return null;
    }
  }
  return null;
}

function requirePool() {
  if (!account) throw new Error("Create or open a wallet first.");
  if (!poolSpec || !poolSpec.ready) throw new Error("Publish the private pool first.");
}

async function selectedNote(notes) {
  const pick = document.querySelector("[data-wallet-note-pick]");
  const index = Number(pick ? pick.value : 0);
  if (!notes.length || !notes[index]) throw new Error("Shield a note first, or save a note code.");
  return { index, item: notes[index] };
}

document.querySelector("[data-wallet-publish-pool]")?.addEventListener("click", async () => {
  const button = document.querySelector("[data-wallet-publish-pool]");
  try {
    if (!account) throw new Error("Create or open a wallet first.");
    if (!poolSpec || !poolSpec.bytecode) await loadPool();
    if (button) button.disabled = true;
    note("Publishing the private pool.", false);
    const hash = await submitSigned(null, 0n, "0x" + poolSpec.bytecode);
    rememberTx(hash);
    note("Waiting for the block.", false);
    const receipt = await waitReceipt(hash);
    const created = receipt && (receipt.contractAddress || receipt.contract_address);
    if (!receipt || receipt.status === "0x0" || receipt.status === "0x00" || !created) {
      throw new Error("The pool was not created. Transaction " + hash);
    }
    const response = await fetch("/api/pool", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: kalFrom(created) || created }),
    });
    const payload = await response.json();
    if (!payload.ready) throw new Error(payload.error || "The explorer did not accept the pool.");
    note("Private pool " + payload.address + ". Transaction " + hash, false);
    await loadPool();
  } catch (error) {
    note(error.message || "The pool was not published.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

document.querySelector("[data-wallet-shield]")?.addEventListener("click", async () => {
  const button = document.querySelector("[data-wallet-shield]");
  try {
    requirePool();
    const units = unitsFromAmount();
    const spend = randomField();
    const rho = randomField();
    if (button) button.disabled = true;
    note("Building the note.", false);
    const built = await proofJob({
      op: "commitment",
      spend: spend.toString(),
      rho: rho.toString(),
      value: units.toString(),
    });
    const hash = await submitSigned(toQ(poolSpec.address), units * UNIT, encodeShield(poolSpec.shield, built.commitment));
    rememberTx(hash);
    note("Waiting for the block.", false);
    const receipt = await waitReceipt(hash);
    if (!receipt || receipt.status === "0x0" || receipt.status === "0x00") {
      throw new Error("The shield did not succeed. Transaction " + hash);
    }
    const notes = await loadNotes();
    notes.push({ spend: spend.toString(), rho: rho.toString(), value: units.toString() });
    await saveNotes(notes);
    await paintNotes();
    refreshBalance();
    note("Shielded " + formatJanus(units * UNIT) + " JANUS. The note stays in this browser. Transaction " + hash, false);
  } catch (error) {
    note(error.message || "The shield did not go through.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

async function spendNote(kind) {
  requirePool();
  const notes = await loadNotes();
  const { index, item } = await selectedNote(notes);
  const valueIn = BigInt(item.value);
  const fee = BigInt(poolSpec.fee || "1");
  if (valueIn <= fee) throw new Error("The note is too small to pay the 0.001 JANUS proof fee.");
  const payout = kind === "unshield" ? valueIn - fee : 0n;
  const valueOut = valueIn - fee - payout;
  let next = null;
  if (kind === "pay") {
    next = toQ(document.querySelector("[data-wallet-private-next]")?.value || "");
    if (!next) throw new Error("Enter the next account.");
  }
  note("Reading the pool.", false);
  const leaves = await readTree();
  const leafIndex = findLeaf(leaves, await commitmentFor(item));
  const newSpend = randomField();
  const newRho = randomField();
  note("Building the private proof. This can take half a minute. It stays in this tab.", false);
  const built = await proofJob({
    op: "prove",
    leaves: leaves.map((leaf) => leaf.toString()),
    index: leafIndex,
    spend: item.spend,
    rho: item.rho,
    valueIn: valueIn.toString(),
    newSpend: newSpend.toString(),
    newRho: newRho.toString(),
    valueOut: valueOut.toString(),
    fee: fee.toString(),
    payout: payout.toString(),
  });
  const data = kind === "pay"
    ? encodeProof(poolSpec.pay, built.packed, hexBody(next))
    : encodeProof(poolSpec.unshield, built.packed, null);
  const hash = await submitSigned(toQ(poolSpec.address), 0n, data);
  rememberTx(hash);
  note("Waiting for the block.", false);
  const receipt = await waitReceipt(hash);
  if (!receipt || receipt.status === "0x0" || receipt.status === "0x00") {
    throw new Error("The private payment did not succeed. Transaction " + hash);
  }
  notes.splice(index, 1);
  const created = { spend: newSpend.toString(), rho: newRho.toString(), value: valueOut.toString() };
  const box = document.querySelector("[data-wallet-note-export]");
  if (kind === "pay" && kalFrom(next) !== kalFrom(account.address)) {
    await saveNotes(notes);
    if (box) {
      box.hidden = false;
      box.textContent = exportNote(created);
    }
    note("Give this note code to the next account. It is not on the explorer. Transaction " + hash, false);
  } else if (kind === "pay") {
    notes.push(created);
    await saveNotes(notes);
    if (box) box.hidden = true;
    note("The note moved. The amount is not on the public record. Transaction " + hash, false);
  } else {
    await saveNotes(notes);
    if (box) box.hidden = true;
    note("Unshielded " + formatJanus(payout * UNIT) + " JANUS to this account. Transaction " + hash, false);
  }
  await paintNotes();
  refreshBalance();
}

document.querySelector("[data-wallet-private-pay]")?.addEventListener("click", async () => {
  const button = document.querySelector("[data-wallet-private-pay]");
  try {
    if (button) button.disabled = true;
    await spendNote("pay");
  } catch (error) {
    note(error.message || "The private payment did not go through.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

document.querySelector("[data-wallet-unshield]")?.addEventListener("click", async () => {
  const button = document.querySelector("[data-wallet-unshield]");
  try {
    if (button) button.disabled = true;
    await spendNote("unshield");
  } catch (error) {
    note(error.message || "The unshield did not go through.", true);
  } finally {
    if (button) button.disabled = false;
  }
});

document.querySelector("[data-wallet-note-accept]")?.addEventListener("click", async () => {
  try {
    requirePool();
    const item = parseNoteCode(document.querySelector("[data-wallet-note-code]")?.value || "");
    if (BigInt(item.value) <= 0n || BigInt(item.value) >= NOTE_LIMIT) throw new Error("That note amount does not fit.");
    note("Checking the pool for this note.", false);
    const leaves = await readTree();
    findLeaf(leaves, await commitmentFor(item));
    const notes = await loadNotes();
    if (!notes.some((saved) => saved.spend === item.spend && saved.rho === item.rho)) notes.push(item);
    await saveNotes(notes);
    await paintNotes();
    note("Note saved in this browser.", false);
  } catch (error) {
    note(error.message || "The note was not saved.", true);
  }
});

window.addEventListener("beforeunload", (event) => {
  if (!account) return;
  event.preventDefault();
  event.returnValue = "";
});
