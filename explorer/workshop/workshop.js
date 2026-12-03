import { callData, constructorData, decodeOutputs, toKal } from "./codec.mjs";

const COMPILER = "https://binaries.soliditylang.org/bin/soljson-v0.8.38+commit.1835d247.js";
const CHAIN_ID = 36530n;
const DATA_LIMIT = 120000;

const sourceBox = document.querySelector("#source");
const statusBox = document.querySelector("#status");
const accountBox = document.querySelector("#account");
const contractBox = document.querySelector("#contract");
const deployBox = document.querySelector("#deploy-fields");
const functionsBox = document.querySelector("#functions");
const compileButton = document.querySelector("#compile");
const connectButton = document.querySelector("#connect");
const deployButton = document.querySelector("#deploy");

let compiled = null;
let account = "";
let worker = null;
let workerReady = null;

function say(message, bad) {
  statusBox.hidden = !message;
  statusBox.className = bad ? "note bad" : "note";
  statusBox.textContent = message || "";
}

function provider() {
  return window.janus && typeof window.janus.request === "function" ? window.janus : null;
}

function request(method, params) {
  const wallet = provider();
  if (!wallet) throw new Error("Install the Janus wallet, then open this page in that browser.");
  return wallet.request({ method, params });
}

async function connect() {
  const accounts = await request("eth_requestAccounts", []);
  const chain = await request("eth_chainId", []);
  if (BigInt(chain) !== CHAIN_ID) throw new Error("This page only deploys on chain 36530.");
  account = toKal(accounts && accounts[0]) || "";
  if (!account) throw new Error("The wallet did not return an account.");
  accountBox.textContent = account;
  connectButton.textContent = "Connected";
}

function ensureWorker() {
  if (workerReady) return workerReady;
  worker = new Worker("/workshop/compiler-worker.js");
  workerReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The compiler took too long to start.")), 45000);
    worker.onmessage = (event) => {
      const data = event.data || {};
      if (data.type === "ready") {
        clearTimeout(timer);
        resolve(worker);
        return;
      }
      if (!data.ok && data.type !== "compiled") {
        clearTimeout(timer);
        reject(new Error(data.error || "The compiler did not start."));
      }
    };
    worker.onerror = () => {
      clearTimeout(timer);
      reject(new Error("The compiler did not start."));
    };
    worker.postMessage({ type: "load", url: COMPILER });
  });
  return workerReady;
}

function compileInput(source) {
  return JSON.stringify({
    language: "Solidity",
    sources: { "Contract.sol": { content: source } },
    settings: {
      evmVersion: "paris",
      optimizer: { enabled: false, runs: 200 },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  });
}

function pickContract(output) {
  if (output.errors) {
    const fatal = output.errors.filter((item) => item.severity === "error");
    if (fatal.length) throw new Error(fatal.map((item) => item.formattedMessage || item.message).join("\n"));
  }
  const contracts = output.contracts && output.contracts["Contract.sol"];
  if (!contracts) throw new Error("The compiler did not return a contract.");
  const names = Object.keys(contracts);
  if (!names.length) throw new Error("The compiler did not return a contract.");
  const name = names[names.length - 1];
  const item = contracts[name];
  const bytecode = item.evm && item.evm.bytecode && item.evm.bytecode.object;
  if (!bytecode) throw new Error(name + " has no bytecode to deploy.");
  return { name, abi: item.abi || [], bytecode };
}

async function compile() {
  compileButton.disabled = true;
  say("Loading Solidity 0.8.38.", false);
  try {
    const live = await ensureWorker();
    const output = await new Promise((resolve, reject) => {
      const onMessage = (event) => {
        const data = event.data || {};
        if (data.type !== "compiled" && data.type !== "ready") {
          live.removeEventListener("message", onMessage);
          reject(new Error(data.error || "The compiler did not finish."));
          return;
        }
        if (data.type === "compiled") {
          live.removeEventListener("message", onMessage);
          if (!data.ok) reject(new Error(data.error || "The compiler did not finish."));
          else resolve(JSON.parse(data.output));
        }
      };
      live.addEventListener("message", onMessage);
      live.postMessage({ type: "compile", input: compileInput(sourceBox.value) });
    });
    compiled = pickContract(output);
    say(compiled.name + " compiled. Bytecode is " + (compiled.bytecode.length / 2) + " bytes.", false);
    paintDeploy();
  } catch (error) {
    compiled = null;
    deployBox.replaceChildren();
    functionsBox.replaceChildren();
    say(error.message || "The compiler did not finish.", true);
  } finally {
    compileButton.disabled = false;
  }
}

function field(input) {
  const label = document.createElement("label");
  label.textContent = (input.name || input.type) + " (" + input.type + ")";
  const box = document.createElement("input");
  box.dataset.arg = "1";
  box.autocomplete = "off";
  box.spellcheck = false;
  if (input.type === "bool") box.placeholder = "true or false";
  else if (input.type === "address") box.placeholder = "JAN address";
  else box.placeholder = input.type;
  label.append(box);
  return label;
}

function valuesFrom(root) {
  return Array.from(root.querySelectorAll("[data-arg]"), (input) => input.value);
}

function paintDeploy() {
  deployBox.replaceChildren();
  functionsBox.replaceChildren();
  if (!compiled) return;
  const ctor = compiled.abi.find((item) => item.type === "constructor") || { inputs: [], stateMutability: "nonpayable" };
  for (const input of ctor.inputs || []) deployBox.append(field(input));
  if (ctor.stateMutability === "payable") {
    const label = document.createElement("label");
    label.textContent = "JANUS to send";
    const box = document.createElement("input");
    box.id = "deploy-value";
    box.value = "0";
    box.inputMode = "decimal";
    label.append(box);
    deployBox.append(label);
  }
  deployButton.hidden = false;
  for (const item of compiled.abi) {
    if (item.type !== "function") continue;
    const card = document.createElement("div");
    card.className = "fn";
    const title = document.createElement("h3");
    const types = (item.inputs || []).map((input) => input.type).join(",");
    title.textContent = item.name + "(" + types + ")";
    card.append(title);
    for (const input of item.inputs || []) card.append(field(input));
    const writing = item.stateMutability !== "view" && item.stateMutability !== "pure";
    if (item.stateMutability === "payable") {
      const label = document.createElement("label");
      label.textContent = "JANUS to send";
      const box = document.createElement("input");
      box.dataset.value = "1";
      box.value = "0";
      box.inputMode = "decimal";
      label.append(box);
      card.append(label);
    }
    const actions = document.createElement("div");
    actions.className = "fn-actions";
    const button = document.createElement("button");
    button.className = writing ? "btn solid" : "btn";
    button.type = "button";
    button.textContent = writing ? "Send" : "Read";
    const result = document.createElement("p");
    result.className = "result";
    button.addEventListener("click", () => runFunction(item, card, result, writing));
    actions.append(button);
    card.append(actions, result);
    functionsBox.append(card);
  }
}

function janusToWei(text) {
  const cleaned = String(text || "0").trim();
  if (!/^\d+(\.\d{1,18})?$/.test(cleaned)) throw new Error("Enter a JANUS amount.");
  const [whole, frac = ""] = cleaned.split(".");
  return BigInt(whole) * 10n ** 18n + BigInt(frac.padEnd(18, "0"));
}

function tooLarge(data) {
  if (data.length > DATA_LIMIT) throw new Error("That bytecode is larger than the wallet will sign.");
}

async function waitForReceipt(hash) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const receipt = await request("eth_getTransactionReceipt", [hash]);
    if (receipt) return receipt;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error("The transaction is still waiting. Look it up from the wallet.");
}

async function deploy() {
  if (!compiled) throw new Error("Compile the contract first.");
  if (!account) await connect();
  const ctor = compiled.abi.find((item) => item.type === "constructor") || { inputs: [] };
  const valueBox = document.querySelector("#deploy-value");
  const value = valueBox ? janusToWei(valueBox.value) : 0n;
  const data = constructorData(compiled.bytecode, ctor.inputs || [], valuesFrom(deployBox));
  tooLarge(data);
  say("Creating this contract uses the spending key. Confirm it in the wallet.", false);
  const tx = { from: account, data, value: "0x" + value.toString(16) };
  const hash = await request("eth_sendTransaction", [tx]);
  say("Waiting for the receipt.", false);
  const receipt = await waitForReceipt(hash);
  if (receipt.status === "0x0") throw new Error("The chain rejected that deploy.");
  const created = toKal(receipt.contractAddress);
  if (!created) throw new Error("The receipt did not include a contract address.");
  contractBox.value = created;
  say(compiled.name + " is at " + created + ".", false);
}

async function runFunction(item, card, result, writing) {
  result.textContent = "";
  try {
    const target = toKal(contractBox.value);
    if (!target) throw new Error("Enter the contract address.");
    const data = callData(item, valuesFrom(card));
    tooLarge(data);
    if (!writing) {
      const raw = await request("eth_call", [{ to: target, data }, "latest"]);
      result.textContent = decodeOutputs(item.outputs || [], raw) || "No return value.";
      return;
    }
    if (!account) await connect();
    const valueBox = card.querySelector("[data-value]");
    const value = valueBox ? janusToWei(valueBox.value) : 0n;
    say("This call uses the spending key. Confirm it in the wallet.", false);
    const hash = await request("eth_sendTransaction", [{
      from: account,
      to: target,
      data,
      value: "0x" + value.toString(16),
    }]);
    const receipt = await waitForReceipt(hash);
    if (receipt.status === "0x0") throw new Error("The chain rejected that call.");
    result.textContent = "Sent. Receipt " + hash + ".";
    say("The call was included.", false);
  } catch (error) {
    result.textContent = error.message || "The wallet did not finish that.";
  }
}

document.querySelector("#editor-form").addEventListener("submit", (event) => event.preventDefault());
compileButton.addEventListener("click", () => { compile(); });
connectButton.addEventListener("click", () => {
  connect().catch((error) => say(error.message || "The wallet did not connect.", true));
});
deployButton.addEventListener("click", () => {
  deployButton.disabled = true;
  deploy().catch((error) => say(error.message || "The deploy did not finish.", true)).finally(() => {
    deployButton.disabled = false;
  });
});

if (!provider()) say("Install the Janus wallet, then open this page in that browser.", false);
