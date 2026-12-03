// Sends a fixed amount from the genesis account to the faucet address.
// Prints the public address and the transaction hash. Does not print the seed or the password.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env.JANUS_ROOT || "/opt/janus";
const amountJanus = 2500000n;
const libUrl = pathToFileURL(process.env.JANUS_FAUCET_LIB || "/opt/janus/explorer/faucet/lib.mjs");

const { kalFrom, janusToWei, openKeystore, signAndSend } = await import(libUrl.href);

function fail(message) {
  console.error(message);
  process.exit(1);
}

const addressFile = process.env.FAUCET_ADDRESS || "/opt/janus/faucet/address";
if (!fs.existsSync(addressFile)) {
  fail("Missing the faucet address file. Install the faucet first. Nothing was sent.");
}
const faucet = fs.readFileSync(addressFile, "utf8").trim();
const shown = kalFrom(faucet);
if (!shown) fail("The faucet address file is not a Janus address. Nothing was sent.");

if (!process.argv.includes("--yes")) {
  console.log("Faucet address: " + shown);
  console.log("This will send " + amountJanus.toString() + " JANUS from the genesis account.");
  console.log("Nothing was sent. Run the same command with --yes when that amount is right.");
  process.exit(0);
}

const passwordFile = path.join(root, "secrets", "keystore.password");
const deployerFile = path.join(root, "secrets", "deployer.address");
const keystoreDir = path.join(root, "secrets", "deployer", "keystore");
const password = fs.readFileSync(passwordFile, "utf8").split(/\r?\n/)[0];
const deployer = fs.readFileSync(deployerFile, "utf8").trim();
const keyFiles = fs.readdirSync(keystoreDir).filter((name) => name.startsWith("UTC--"));
if (keyFiles.length !== 1) {
  fail("Expected one genesis keystore file. Nothing was sent.");
}
const keystore = JSON.parse(fs.readFileSync(path.join(keystoreDir, keyFiles[0]), "utf8"));
let opened;
try {
  opened = await openKeystore(keystore, password);
} catch {
  fail("Could not open the genesis keystore. Nothing was sent.");
}
const openedKal = kalFrom(opened.address);
const want = kalFrom(deployer);
if (!openedKal || !want || openedKal.slice(3).toLowerCase() !== want.slice(3).toLowerCase()) {
  fail("The keystore address does not match the genesis address. Nothing was sent.");
}

const rpcUrl = process.env.JANUS_RPC || "http://127.0.0.1:8545";
const balanceResponse = await fetch(rpcUrl, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "qrl_getBalance",
    params: [opened.address, "latest"],
  }),
});
const balancePayload = await balanceResponse.json();
const balance = BigInt(balancePayload.result || "0x0");
const value = janusToWei(amountJanus);
if (balance < value + janusToWei(1n)) {
  fail("The genesis account does not have enough coins for this transfer. Nothing was sent.");
}

const hash = await signAndSend({
  seed: opened.seed,
  to: shown,
  valueWei: value,
  rpcUrl,
});
console.log("Sent " + amountJanus.toString() + " JANUS to " + shown);
console.log("Transaction: " + hash);
