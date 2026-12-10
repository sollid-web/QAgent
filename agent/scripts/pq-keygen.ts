import { webcrypto } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

function toHex(bytes: Uint8Array): string {
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

const seed = webcrypto.getRandomValues(new Uint8Array(32));
const keys = ml_dsa65.keygen(seed);
const seedHex = toHex(seed);
const publicKeyHex = toHex(keys.publicKey);

console.error("Store the seed only as a worker secret; never commit or share it.");
console.log(`PQ_ML_DSA65_SEED=${seedHex}`);
console.log(`PQ_ML_DSA65_PUBLIC_KEY=${publicKeyHex}`);
seed.fill(0);
keys.secretKey.fill(0);
