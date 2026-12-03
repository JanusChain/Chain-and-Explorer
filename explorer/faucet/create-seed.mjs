// Creates the faucet account once. Prints the public address only.

import fs from "node:fs";
import path from "node:path";
import { createAccount, kalFrom, openSeed } from "./lib.mjs";

const seedFile = process.env.FAUCET_SEED || "/opt/janus/faucet/secrets/seed";
const addressFile = process.env.FAUCET_ADDRESS || "/opt/janus/faucet/address";

fs.mkdirSync(path.dirname(seedFile), { recursive: true });
fs.mkdirSync(path.dirname(addressFile), { recursive: true });

let seed;
if (fs.existsSync(seedFile)) {
  seed = openSeed(fs.readFileSync(seedFile, "utf8").trim()).seed;
  console.log("Faucet seed already exists. It was not printed.");
} else {
  const created = createAccount();
  seed = created.seed;
  fs.writeFileSync(seedFile, seed + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(seedFile, 0o600);
  } catch {
    // Windows does not use this mode. The install script sets it on the VPS.
  }
  console.log("Faucet seed written. It was not printed.");
}

const shown = kalFrom(openSeed(seed).address);
fs.writeFileSync(addressFile, shown + "\n", { mode: 0o644 });
console.log("Faucet address: " + shown);
