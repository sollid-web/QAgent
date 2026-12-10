import { chmod, mkdir, open, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mldsa87 } from "@qorechain/pqc";
import { deriveQDayPqSeed, qdayProofOfPossessionMessage } from "../src/pq-seal";

function toHex(bytes: Uint8Array): `0x${string}` {
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const accountIndex = args.indexOf("--account");
const account = accountIndex >= 0 ? args[accountIndex + 1] : undefined;
const chainIndex = args.indexOf("--chain-id");
const chainId = chainIndex >= 0 ? args[chainIndex + 1] : undefined;

if (!account || !chainId) {
  throw new Error("Usage: pnpm --filter agent pq:keygen:qday -- --account <QoreChain-native-account-address> --chain-id <QoreChain-native-chain-id>");
}

const secretPath = fileURLToPath(new URL("../.dev.vars", import.meta.url));
let existing = "";
try {
  existing = await readFile(secretPath, "utf8");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
if (/^PQ_ML_DSA87_SEED=/m.test(existing)) {
  throw new Error(`PQ_ML_DSA87_SEED already exists in ${secretPath}; refusing to overwrite it`);
}

const mnemonic = (await readFile(0, "utf8")).trim();
if (!mnemonic) throw new Error("Provide a dedicated BIP-39 mnemonic through stdin; never pass it as a command-line argument");
const seed = deriveQDayPqSeed(account, mnemonic);
let secretKey: Uint8Array | undefined;
try {
  const keys = mldsa87.keygen(seed);
  secretKey = keys.secretKey;
  const publicKey = toHex(keys.publicKey);
  const proofMessage = qdayProofOfPossessionMessage(chainId, account, publicKey);
  const proof = mldsa87.sign(keys.secretKey, new TextEncoder().encode(proofMessage));
  await mkdir(dirname(secretPath), { recursive: true, mode: 0o700 });
  const file = await open(secretPath, "a", 0o600);
  try {
    await file.writeFile(`${existing.endsWith("\n") || existing.length === 0 ? "" : "\n"}PQ_ML_DSA87_SEED=${toHex(seed)}\n`);
    await file.chmod(0o600);
    await file.sync();
  } finally {
    await file.close();
  }
  await chmod(secretPath, 0o600);
  console.log(`Saved the private seed in ignored file ${secretPath} with mode 0600.`);
  console.log(`QDay ML-DSA-87 public key: ${publicKey}`);
  console.log(`QDay proof-of-possession message: ${proofMessage}`);
  console.log(`QDay proof-of-possession signature: ${toHex(proof)}`);
  console.log(`Recover this same key with: qorechaind tx pqc recover-key qagent-pq ${account} --derivation adapter`);
  console.log(`Register it with: qorechaind tx pqc register-key-v2 dilithium5 ${publicKey.slice(2)} hybrid --from <classical-key> --pqc-key qagent-pq --chain-id ${chainId}`);
} finally {
  seed.fill(0);
  secretKey?.fill(0);
}
