const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an,
  0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
  0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an,
  0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n,
  0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
  0x000000000000800an, 0x800000008000000an, 0x8000000080008081n,
  0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

const RHO = [
  0, 1, 62, 28, 27,
  36, 44, 6, 55, 20,
  3, 10, 43, 25, 39,
  41, 45, 15, 21, 8,
  18, 2, 61, 56, 14,
];

const MASK64 = (1n << 64n) - 1n;

function rotl(x, n) {
  const shift = BigInt(n);
  return ((x << shift) | (x >> (64n - shift))) & MASK64;
}

function keccakF(state) {
  for (let round = 0; round < 24; round += 1) {
    const c = new Array(5);
    for (let x = 0; x < 5; x += 1) {
      c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    for (let x = 0; x < 5; x += 1) {
      const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y += 1) state[x + 5 * y] ^= d;
    }
    const next = new Array(25);
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        const nx = y;
        const ny = (2 * x + 3 * y) % 5;
        const rho = RHO[x + 5 * y];
        next[nx + 5 * ny] = rho ? rotl(state[x + 5 * y], rho) : state[x + 5 * y];
      }
    }
    for (let y = 0; y < 5; y += 1) {
      for (let x = 0; x < 5; x += 1) {
        const left = next[((x + 1) % 5) + 5 * y];
        const right = next[((x + 2) % 5) + 5 * y];
        state[x + 5 * y] = next[x + 5 * y] ^ ((~left) & right & MASK64);
      }
    }
    state[0] = (state[0] ^ RC[round]) & MASK64;
  }
}

function absorb(state, block) {
  for (let i = 0; i < block.length; i += 8) {
    let lane = 0n;
    for (let b = 0; b < 8; b += 1) lane |= BigInt(block[i + b]) << BigInt(8 * b);
    state[i / 8] ^= lane;
  }
}

export function keccak256(input) {
  const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input));
  const rate = 136;
  const state = new Array(25).fill(0n);
  let offset = 0;
  while (offset + rate <= bytes.length) {
    absorb(state, bytes.subarray(offset, offset + rate));
    keccakF(state);
    offset += rate;
  }
  const block = new Uint8Array(rate);
  block.set(bytes.subarray(offset));
  block[bytes.length - offset] ^= 0x01;
  block[rate - 1] ^= 0x80;
  absorb(state, block);
  keccakF(state);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number((state[Math.floor(i / 8)] >> BigInt((i % 8) * 8)) & 0xffn);
  }
  return out;
}

export function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function hexToBytes(hex) {
  const body = String(hex || "").replace(/^0x/i, "");
  if (body.length % 2) throw new Error("That hex value is incomplete.");
  if (!/^[0-9a-fA-F]*$/.test(body)) throw new Error("That hex value is not usable.");
  const out = new Uint8Array(body.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(body.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function kalBody(value) {
  const text = String(value || "").trim();
  const match = text.match(/^(?:JAN|0x)([0-9a-fA-F]{40})$/);
  return match ? match[1].toLowerCase() : "";
}

export function toKal(value) {
  const body = kalBody(value);
  return body ? "JAN" + body : "";
}

function word(hex) {
  if (hex.length > 64) throw new Error("That number does not fit in one word.");
  return hex.padStart(64, "0");
}

function encodeWord(type, value) {
  if (type === "address") return word(kalBody(value) || (() => { throw new Error("Enter a JAN address."); })());
  if (type === "bool") {
    const text = String(value).trim().toLowerCase();
    if (text !== "true" && text !== "false" && text !== "1" && text !== "0") {
      throw new Error("Enter true or false.");
    }
    return word(text === "true" || text === "1" ? "1" : "0");
  }
  if (/^uint\d*$/.test(type)) {
    const text = String(value).trim();
    if (!/^\d+$/.test(text)) throw new Error("Enter a whole number.");
    return word(BigInt(text).toString(16));
  }
  if (/^int\d*$/.test(type)) {
    const text = String(value).trim();
    if (!/^-?\d+$/.test(text)) throw new Error("Enter a whole number.");
    let number = BigInt(text);
    if (number < 0n) number = (1n << 256n) + number;
    if (number < 0n || number >= 1n << 256n) throw new Error("That number does not fit.");
    return word(number.toString(16));
  }
  const fixed = type.match(/^bytes(\d+)$/);
  if (fixed) {
    const size = Number(fixed[1]);
    const raw = hexToBytes(String(value).trim() || "0x");
    if (raw.length > size) throw new Error("That value is too long.");
    const padded = new Uint8Array(32);
    padded.set(raw);
    return bytesToHex(padded);
  }
  throw new Error("That argument type is not supported yet.");
}

function isDynamic(type) {
  return type === "string" || type === "bytes" || type.endsWith("[]");
}

export function encodeArguments(types, values) {
  if (types.length !== values.length) throw new Error("Fill in every argument.");
  const head = [];
  const tail = [];
  let dynamic = 0;
  for (const type of types) if (isDynamic(type)) dynamic += 1;
  let offset = types.length * 32;
  for (let i = 0; i < types.length; i += 1) {
    const type = types[i];
    const value = values[i];
    if (type.endsWith("[]") || type.startsWith("tuple")) {
      throw new Error("That argument type is not supported yet.");
    }
    if (type === "string" || type === "bytes") {
      head.push(word(offset.toString(16)));
      const raw = type === "string" ? new TextEncoder().encode(String(value)) : hexToBytes(String(value).trim() || "0x");
      const words = Math.ceil(raw.length / 32) * 32;
      const padded = new Uint8Array(words);
      padded.set(raw);
      tail.push(word(raw.length.toString(16)) + bytesToHex(padded));
      offset += 32 + words;
    } else {
      head.push(encodeWord(type, value));
    }
  }
  return head.join("") + tail.join("");
}

export function selector(signature) {
  return "0x" + bytesToHex(keccak256(signature)).slice(0, 8);
}

export function callData(item, values) {
  const types = (item.inputs || []).map((input) => input.type);
  const signature = item.name + "(" + types.join(",") + ")";
  return selector(signature) + encodeArguments(types, values);
}

export function constructorData(bytecode, inputs, values) {
  const body = String(bytecode || "").replace(/^0x/i, "");
  if (!body || !/^[0-9a-fA-F]+$/.test(body)) throw new Error("Compile the contract before deploying it.");
  const types = (inputs || []).map((input) => input.type);
  return "0x" + body + encodeArguments(types, values);
}

function readWord(data, index) {
  const start = index * 64;
  if (data.length < start + 64) throw new Error("The contract returned a short value.");
  return data.slice(start, start + 64);
}

export function decodeOutputs(outputs, hex) {
  const data = String(hex || "").replace(/^0x/i, "");
  if (!outputs || !outputs.length) return data ? "0x" + data : "";
  if (!data || data === "0") return "";
  const values = outputs.map((output, index) => {
    const type = output.type;
    if (type.endsWith("[]") || type.startsWith("tuple")) return "0x" + data;
    if (type === "string" || type === "bytes") {
      const offset = Number(BigInt("0x" + readWord(data, index))) * 2;
      const length = Number(BigInt("0x" + data.slice(offset, offset + 64)));
      const raw = hexToBytes(data.slice(offset + 64, offset + 64 + length * 2));
      return type === "string" ? new TextDecoder().decode(raw) : "0x" + bytesToHex(raw);
    }
    const wordHex = readWord(data, index);
    if (type === "address") return toKal("0x" + wordHex.slice(24));
    if (type === "bool") return BigInt("0x" + wordHex) === 0n ? "false" : "true";
    if (/^uint\d*$/.test(type)) return BigInt("0x" + wordHex).toString();
    if (/^int\d*$/.test(type)) {
      let number = BigInt("0x" + wordHex);
      if (number >= 1n << 255n) number -= 1n << 256n;
      return number.toString();
    }
    return "0x" + wordHex.replace(/^0+/, "") || "0x0";
  });
  if (values.length === 1) return values[0];
  return values.map((value, index) => (outputs[index].name || "value") + ": " + value).join("\n");
}
