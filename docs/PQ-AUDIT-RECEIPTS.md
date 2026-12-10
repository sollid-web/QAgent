# Post-quantum audit receipts

The agent can seal its complete audit set with SHA-256 and ML-DSA-65 (FIPS 204), without changing the deployed QAgentVault v4 contract. The Merkle set contains every persisted decision log row, each invoice's raw-text SHA-256 and on-chain reference hash, and each recorded on-chain reverted attack proof. Each visible record carries a Merkle witness; the signed message binds the root to the configured chain ID and vault address.

## Configure the signing key

Generate a fresh 32-byte seed and its public key locally:

```sh
pnpm --filter agent pq:keygen
```

Keep `PQ_ML_DSA65_SEED` private. Set it as a Worker secret; the public key is derived from the seed and returned by the evidence endpoint:

```sh
pnpm --filter agent exec wrangler secret put PQ_ML_DSA65_SEED
pnpm --filter agent deploy:agent
```

Paste only the seed value at the Wrangler prompt. Never commit the seed or a generated key file. The API reports `verificationStatus: "unconfigured"` and does not claim verification until this secret is present. The exposed key fingerprint can be pinned outside the Worker deployment for identity assurance.

ML-DSA-65 signing is compute-intensive. Cloudflare Workers Free permits 10 ms CPU per request; this pure-JavaScript implementation took roughly 100 ms each for key derivation and signing in a local benchmark. Enable the feature on a Workers Paid plan (30 seconds default CPU limit), or it may hit the Free CPU limit.

## Retrieve and verify a receipt

Fetch the evidence bundle or the sealed audit-log envelope, then verify its signature and all included Merkle witnesses:

```sh
curl -fsS "$AGENT_URL/api/evidence" -o /tmp/qagent-evidence.json
pnpm --filter agent pq:verify -- /tmp/qagent-evidence.json

curl -fsS "$AGENT_URL/api/log?sealed=1" -o /tmp/qagent-log.json
pnpm --filter agent pq:verify -- /tmp/qagent-log.json
```

`/api/log` without `sealed=1` keeps its existing array response and adds a root and inclusion witness to each returned row. `/api/log?sealed=1` returns `{ "rows": [...], "nextBefore": ..., "auditSeal": {...}, "qdayAuditSeal": {...} }`, so configured signatures and public keys accompany the rows. Pass `before=<log-id>` to page through older decisions; each page uses the same root for the same database snapshot. `/api/evidence` also includes both seals, invoice hashes and proofs, log proofs, and proofs for the reverted red-team transactions.

The ML-DSA-65 signature covers the UTF-8 `message` field in `auditSeal`, using context `QAgent Audit Receipt v1`. Its `root` is a domain-separated SHA-256 Merkle root; odd nodes are paired with themselves. The verifier command checks either configured signature (and both if present), then verifies every included witness against that root.

## QDay-native ML-DSA-87 identity and receipt anchor

QDay's EVM precompile uses ML-DSA-87 (algorithm ID `1`), with 2592-byte public keys and 4627-byte signatures. The agent can emit a second, QDay-compatible `qdayAuditSeal` without replacing the existing ML-DSA-65 seal. It binds the same Merkle root to chain ID, the QAgentPQVerifier address, the registered EVM identity, the QAgentVault address, and leaf count. The dashboard reports “ready” only after the account's registered key is possession-proven, matches the signing key, and the live `pqcVerify` precompile accepts the signature.

Generate a key and proof-of-possession payload for the QoreChain native account that will register it. The command reads a dedicated BIP-39 mnemonic from stdin; do not use the wallet's existing recovery phrase:

```sh
pnpm --filter agent pq:keygen:qday -- --account qday1your_native_account --chain-id your-native-chain-id
```

The derivation matches QoreChain's account-bound `adapter` scheme: `SHAKE256("qorechain:pqc:v1|<native-account>|<mnemonic>", 32)`. The command stores the derived seed in `agent/.dev.vars` with mode `0600` (ignored by Git); it prints only the public key and proof-of-possession material. Supply the native Cosmos chain ID used by `qorechaind`—it is distinct from the EVM chain ID `44005`. Recover the same key with QoreChain's `qorechaind tx pqc recover-key qagent-pq <native-account> --derivation adapter`, feeding it the same dedicated mnemonic through stdin. Then register it with `qorechaind tx pqc register-key-v2 dilithium5 <public-key-hex> hybrid --from <classical-key> --pqc-key qagent-pq --chain-id <native-chain-id>`. Use `hybrid`, not `pqc_only`, to preserve the account's classical transaction path. Verify the registration reports `possession_proven: true` before using it.

Configure the Worker with `PQ_ML_DSA87_SEED` as a secret, `PQ_ML_DSA87_ACCOUNT` as the matching EVM address, and `PQ_RECEIPT_VERIFIER_ADDRESS` as the deployed extension address. The EVM and native addresses must refer to the same QDay account. The verifier address is not known until the separate extension contract has been deployed.

`contracts/src/QAgentPQVerifier.sol` is an optional extension; it does not change the live v4 vault. Its `anchorReceipt(vault, root, leafCount, signature)` call checks `pqcKeyStatus(msg.sender)`, requires algorithm ID `1` and proven possession, and verifies the signature through `0x0A01`. The exact bytes signed are:

```solidity
abi.encode("QAgentPQReceiptAnchor/v1", block.chainid, address(verifier), account, vault, root, leafCount)
```

Only the registered account can anchor its own receipt. Duplicate roots for the same account and vault are rejected. Foundry tests use precompile mocks to exercise the verifier and ensure it fails closed when the precompiles return no data; these tests do not establish that the live network supports the precompiles.

Check precompile availability before deploying:

```sh
cast call 0x0000000000000000000000000000000000000a02 \
  'pqcKeyStatus(address)(bool,uint8,bytes,bool)' 0xYOUR_QDAY_EVM_ACCOUNT --rpc-url https://rpc-test.qday.info
```

Deploy only after the key-status and signature-verification precompiles are active and the identity registration reports possession proof:

```sh
cd contracts
forge build
forge create src/QAgentPQVerifier.sol:QAgentPQVerifier \
  --rpc-url aevum --private-key "$QDAY_DEPLOYER_KEY" --broadcast
```

After deployment, verify the contract's domain and stored anchor with:

```sh
cast call "$QAGENT_PQ_VERIFIER" \
  'receiptMessage(address,address,bytes32,uint64)(bytes)' \
  0xYOUR_QDAY_EVM_ACCOUNT 0xYOUR_QAGENT_VAULT 0xMERKLE_ROOT 1 --rpc-url aevum
cast call "$QAGENT_PQ_VERIFIER" \
  'anchoredReceipts(address,address,bytes32)(bool)' \
  0xYOUR_QDAY_EVM_ACCOUNT 0xYOUR_QAGENT_VAULT 0xMERKLE_ROOT --rpc-url aevum
```

The `forge create` command broadcasts a deployment; do not run it while the precompiles are inactive. ML-DSA-87 signing is compute-intensive, so use a Cloudflare Workers plan whose CPU allowance covers signing and precompile checks.

## Live precompile status

The published QoreChain EVM precompile guide describes `pqcVerify` at `0x0A01` and key registration status at `0x0A02`; governance must activate them. On 2026-12-09, the configured Aevum RPC returned chain ID `0xabe5` (44005), but `pqcKeyStatus(address)` at `0x0000000000000000000000000000000000000a02` returned empty data. The agent therefore reports `precompile-unavailable`, the native seal is not marked anchor-ready, and the extension contract has not been deployed. Live native identity/anchoring remains blocked until QDay activates the precompiles and an owner registers a possession-proven ML-DSA-87 key.

Reference: [QoreChain EVM precompiles](https://github.com/qorechain/qorechain-core/blob/main/docs/EVM_PRECOMPILES.md#pqc-precompiles).
