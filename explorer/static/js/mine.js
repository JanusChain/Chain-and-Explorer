const status = document.querySelector("[data-mine-status]");
const rate = document.querySelector("[data-mine-rate]");
const workLine = document.querySelector("[data-mine-work]");
const passLine = document.querySelector("[data-mine-pass]");
const paidHost = document.querySelector("[data-mine-paid]");
const ergonNote = document.querySelector("[data-ergon-note]");
const ergonCards = {
  mined: document.querySelector("[data-ergon-mined]"),
  left: document.querySelector("[data-ergon-left]"),
  difficulty: document.querySelector("[data-ergon-difficulty]"),
  finder: document.querySelector("[data-ergon-finder]"),
  validator: document.querySelector("[data-ergon-validator]"),
};
const addressInput = document.querySelector("[data-mine-address]");
const startButton = document.querySelector("[data-mine-start]");
const stopButton = document.querySelector("[data-mine-stop]");

const SITE_KEY = "6LfXefgtAAAAAEIM41ikaR9XOdJOD411bY28pyfJ";

let worker = null;
let job = null;
let running = false;
let accepted = 0;
let minePass = "";
let beatTimer = 0;
let paidTimer = 0;

async function refreshErgon() {
  if (!ergonNote) return;
  try {
    const response = await fetch("/api/ergon/stats");
    const body = await response.json();
    if (!body.ok) {
      ergonNote.textContent = body.error || "The chain has not answered yet.";
      return;
    }
    ergonCards.mined.textContent = body.mined;
    ergonCards.left.textContent = body.left;
    ergonCards.difficulty.textContent = body.difficulty;
    ergonCards.finder.textContent = body.finder;
    ergonCards.validator.textContent = body.validator;
    ergonNote.textContent = "Slot " + body.slot + ". These figures come from the chain and refresh while this page is open. A missed turn mints nothing.";
  } catch (error) {
    ergonNote.textContent = "The chain has not answered yet.";
  }
}

function note(text) {
  status.hidden = false;
  status.textContent = text;
}

function hexToInt(value) {
  try {
    return BigInt(value);
  } catch (error) {
    return 0n;
  }
}

function addressBytes(value) {
  const text = String(value || "").trim();
  const body = text.replace(/^JAN/i, "").replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{40}$/.test(body)) return null;
  return body.toLowerCase();
}

async function rpc(method, params, extra) {
  const response = await fetch("/api/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params, ...extra }),
  });
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message || payload.error || "The node rejected that.");
  if (payload.ok === false) throw new Error(payload.error || "The node rejected that.");
  return payload.result;
}

function kept(result) {
  if (result === true) return { accepted: true, number: 0 };
  if (result && result.accepted) return result;
  return null;
}

async function captchaToken() {
  if (!window.grecaptcha || typeof window.grecaptcha.execute !== "function") {
    return "local";
  }
  return new Promise((resolve, reject) => {
    window.grecaptcha.ready(() => {
      window.grecaptcha.execute(SITE_KEY, { action: "mine" }).then(resolve, () => {
        reject(new Error("The person check did not complete. Try again."));
      });
    });
  });
}

async function openMine(address) {
  const token = await captchaToken();
  const response = await fetch("/api/mine/open", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, captcha: token }),
  });
  const payload = await response.json();
  if (!payload.ok) throw new Error(payload.error || "The search could not start.");
  minePass = payload.pass;
  passLine.hidden = false;
  passLine.textContent = "Search pass " + payload.pass + ". " + formatLeft(payload.secondsLeft) + " left today. The command-line program uses this same pass.";
  return payload;
}

function formatLeft(seconds) {
  const whole = Math.max(0, Number(seconds) || 0);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  return hours + "h " + minutes + "m";
}

async function beat() {
  if (!running || !minePass) return;
  const response = await fetch("/api/mine/beat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pass: minePass }),
  });
  const payload = await response.json();
  if (!payload.ok) {
    stopSearch();
    note(payload.error || "The day's time is used.");
    return;
  }
  if (passLine && !passLine.hidden) {
    passLine.textContent = "Search pass " + minePass + ". " + formatLeft(payload.secondsLeft) + " left today.";
  }
}

async function walletAddress() {
  const provider = window.janus;
  if (!provider || typeof provider.request !== "function") return "";
  const accounts = await provider.request({ method: "eth_requestAccounts" });
  const first = Array.isArray(accounts) ? accounts[0] : "";
  if (!first) return "";
  const body = String(first).replace(/^0x/i, "").replace(/^JAN/i, "");
  return /^[0-9a-fA-F]{40}$/.test(body) ? "JAN" + body : "";
}

async function loadWork() {
  const work = await rpc("qrl_getWork", []);
  job = work;
  const difficulty = hexToInt(work.difficulty).toLocaleString();
  const slot = hexToInt(work.slot).toString();
  workLine.textContent = "Algorithm Keccak-256. Difficulty " + difficulty + ". Slot " + slot + ". One ergon can be paid in the block for this slot.";
  return work;
}

function stopSearch() {
  running = false;
  if (worker) worker.postMessage({ kind: "stop" });
  if (beatTimer) clearInterval(beatTimer);
  beatTimer = 0;
  startButton.disabled = false;
  stopButton.disabled = true;
}

async function submit(foundNonce) {
  const body = addressBytes(addressInput.value);
  const result = await rpc(
    "qrl_submitWork",
    [foundNonce, "JAN" + body, job.timestamp, job.parentHash],
    { minePass }
  );
  const row = kept(result);
  if (row) {
    accepted += 1;
    const label = row.number ? " Guess " + row.number + " on this node." : "";
    note("Ergon accepted. The block now being written can pay this address once." + label + " Accepted this visit: " + accepted + ".");
    loadPaid();
  } else {
    note("That guess was short of the target. The search is still going.");
  }
}

function startWorker(resumeNonce) {
  if (worker) worker.terminate();
  worker = new Worker("/js/mine-worker.js", { type: "module" });
  worker.onmessage = async (event) => {
    const message = event.data;
    if (!running || !job) return;
    if (message.kind === "rate") {
      const seconds = Math.max(message.ms / 1000, 0.001);
      rate.textContent = Math.round(message.tried / seconds).toLocaleString() + " guesses a second, one core";
    }
    if (message.kind === "yield") {
      const current = job;
      try {
        const next = await loadWork();
        if (next.parentHash !== current.parentHash || next.timestamp !== current.timestamp) {
          note("The ergon moved. Searching the new one.");
          startWorker("0");
          return;
        }
      } catch (error) {
        note(error.message);
      }
      startWorker(message.nonce);
    }
    if (message.kind === "found") {
      const seconds = Math.max(message.ms / 1000, 0.001);
      rate.textContent = Math.round(message.tried / seconds).toLocaleString() + " guesses a second, one core";
      try {
        await submit(message.nonce);
      } catch (error) {
        note(error.message);
        if (/6 hours|person check|search pass/i.test(error.message)) stopSearch();
      }
      if (running) {
        try {
          await loadWork();
        } catch (error) {
          note(error.message);
          return;
        }
        startWorker("0");
      }
    }
  };
  const body = addressBytes(addressInput.value);
  worker.postMessage({
    kind: "start",
    chainId: job.chainId,
    slot: job.slot,
    parentHash: job.parentHash,
    address: body,
    target: job.target,
    nonce: resumeNonce || "0",
  });
}

async function loadPaid() {
  const body = addressBytes(addressInput.value);
  if (!body || !paidHost) return;
  const response = await fetch("/api/ergon?a=" + encodeURIComponent("JAN" + body), {
    headers: { accept: "application/json" },
  });
  const payload = await response.json();
  paidHost.textContent = "";
  if (!payload.ok) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = payload.error || "The payment list is not available.";
    paidHost.append(empty);
    return;
  }
  const rows = payload.payments || [];
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No paid ergon yet. A payment appears here when a block includes one for this address.";
    paidHost.append(empty);
    return;
  }
  const table = document.createElement("table");
  const head = document.createElement("tr");
  ["Ergon", "When", "Finder", "Validator"].forEach((label) => {
    const cell = document.createElement("th");
    cell.textContent = label;
    head.append(cell);
  });
  table.append(head);
  rows.forEach((row) => {
    const line = document.createElement("tr");
    const link = document.createElement("a");
    link.href = row.href;
    link.textContent = "Block " + row.block;
    const first = document.createElement("td");
    first.append(link);
    const when = document.createElement("td");
    when.textContent = row.time || "";
    const finder = document.createElement("td");
    finder.textContent = row.finder;
    const validator = document.createElement("td");
    validator.textContent = row.validator;
    line.append(first, when, finder, validator);
    table.append(line);
  });
  paidHost.append(table);
}

startButton.addEventListener("click", async () => {
  const typed = addressBytes(addressInput.value);
  if (!typed) {
    note("Enter a JAN address, or connect the wallet.");
    return;
  }
  startButton.disabled = true;
  stopButton.disabled = false;
  running = true;
  note("Asking for the person check.");
  try {
    await openMine("JAN" + typed);
    await loadWork();
    await loadPaid();
  } catch (error) {
    running = false;
    startButton.disabled = false;
    stopButton.disabled = true;
    note(error.message);
    return;
  }
  note("Searching. This does not use the spending key or the validator key. A faster computer still finds more answers.");
  if (paidTimer) clearInterval(paidTimer);
  paidTimer = setInterval(loadPaid, 15000);
  beatTimer = setInterval(() => {
    beat().catch((error) => note(error.message));
  }, 15000);
  startWorker("0");
});

stopButton.addEventListener("click", () => {
  stopSearch();
  note("Stopped. An ergon already accepted can still be included once.");
});

document.querySelector("[data-mine-wallet]").addEventListener("click", async () => {
  try {
    const found = await walletAddress();
    if (!found) {
      note("Install the Janus wallet in Chrome, Brave, or Firefox, then open this page in that browser.");
      return;
    }
    addressInput.value = found;
    note("The wallet address is filled in. Starting a search still does not ask it to sign.");
    loadPaid();
  } catch (error) {
    note(error.message || "The wallet did not share an address.");
  }
});

addressInput.addEventListener("change", () => {
  loadPaid().catch(() => {});
});

refreshErgon();
setInterval(refreshErgon, 15000);
