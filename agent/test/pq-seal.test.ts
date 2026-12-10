import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createQDayAuditSeal,
  deriveQDayPqSeed,
  qdayProofOfPossessionMessage,
  sealAudit,
  verifyAuditProof,
  verifyAuditSignature,
  verifyQDayAuditSeal,
  type AuditItem,
} from "../src/pq-seal";

const seed = `0x${"07".repeat(32)}`;
const records: AuditItem[] = [
  { type: "decision", id: "12", data: { kind: "BLOCK", title: "Unknown payee", invoiceId: 3 } },
  { type: "invoice", id: "3", data: { ref: "INV-3", invoiceHash: `0x${"ab".repeat(32)}`, status: "blocked" } },
  { type: "revert", id: `0x${"cd".repeat(32)}`, data: { refusedWith: "UnknownPayee", txHash: `0x${"cd".repeat(32)}` } },
];

describe("ML-DSA-65 audit seals", () => {
  it("creates deterministic SHA-256 Merkle roots, signatures and verifiable inclusion proofs", async () => {
    const first = await sealAudit(records, { chainId: 44005, vault: "0xE4880562F4955Afb9Fb963fB85A517Ae2F0B3f61", seed });
    const second = await sealAudit(records.slice().reverse(), {
      chainId: 44005,
      vault: "0xe4880562f4955afb9fb963fb85a517ae2f0b3f61",
      seed,
    });

    assert.equal(first.seal.root, second.seal.root);
    assert.equal(first.seal.signature, second.seal.signature);
    assert.equal(first.seal.verificationStatus, "verified");
    assert.equal(first.seal.publicKey?.length, 2 + 1952 * 2);
    assert.equal(first.seal.signature?.length, 2 + 3309 * 2);
    assert.equal(verifyAuditSignature(first.seal), true);

    for (const record of records) {
      const proof = first.proofs.get(`${record.type}:${record.id}`);
      assert.ok(proof);
      assert.equal(await verifyAuditProof(proof, first.seal.root), true);
    }

    const changed = { ...first.proofs.get("invoice:3")!, record: { ...records[1], data: { ref: "INV-3", invoiceHash: "changed", status: "blocked" } } };
    assert.equal(await verifyAuditProof(changed, first.seal.root), false);
  });

  it("does not claim verification when no signing seed is configured", async () => {
    const result = await sealAudit(records, { chainId: 44005, vault: "0xE4880562F4955Afb9Fb963fB85A517Ae2F0B3f61" });
    assert.equal(result.seal.verificationStatus, "unconfigured");
    assert.equal(result.seal.verified, false);
    assert.equal(result.seal.publicKey, null);
    assert.equal(result.seal.signature, null);
  });

  it("creates QDay-compatible ML-DSA-87 receipts bound to the identity, verifier, vault, and Merkle root", async () => {
    const root = `0x${"ab".repeat(32)}` as const;
    const seal = await createQDayAuditSeal({
      chainId: 44005,
      account: "0x0000000000000000000000000000000000000001",
      verifier: "0x0000000000000000000000000000000000000002",
      vault: "0xE4880562F4955Afb9Fb963fB85A517Ae2F0B3f61",
      root,
      leafCount: 3,
      seed: `0x${"09".repeat(32)}`,
    });

    assert.equal(seal.algorithm, "ML-DSA-87");
    assert.equal(seal.publicKey?.length, 2 + 2592 * 2);
    assert.equal(seal.signature?.length, 2 + 4627 * 2);
    assert.equal(seal.signatureVerified, true);
    assert.equal(seal.identityStatus, "signature-not-configured");
    assert.equal(seal.anchorReady, false);
    assert.equal(verifyQDayAuditSeal(seal), true);
    assert.equal(verifyQDayAuditSeal({ ...seal, root: `0x${"cd".repeat(32)}` }), false);
  });

  it("rejects QDay receipt signing with incomplete identity configuration or malformed seed", async () => {
    const common = {
      chainId: 44005,
      vault: "0xE4880562F4955Afb9Fb963fB85A517Ae2F0B3f61",
      root: `0x${"ab".repeat(32)}` as const,
      leafCount: 1,
    };
    await assert.rejects(createQDayAuditSeal({ ...common, account: "0x0000000000000000000000000000000000000001" }), /configured together/);
    await assert.rejects(
      createQDayAuditSeal({
        ...common,
        account: "0x0000000000000000000000000000000000000001",
        verifier: "0x0000000000000000000000000000000000000002",
        seed: "0x12",
      }),
      /32-byte hexadecimal seed/,
    );
  });

  it("uses the documented QDay ML-DSA-87 possession-proof message", () => {
    const publicKey = `0x${"ab".repeat(2592)}` as const;
    assert.equal(
      qdayProofOfPossessionMessage("qorechain-diana", "qday1exampleaccount", publicKey),
      `qorechain-pqc-pop-v1|qorechain-diana|1|qday1exampleaccount|${"ab".repeat(2592)}`,
    );
  });

  it("derives account-bound ML-DSA-87 seeds using QoreChain's adapter format", () => {
    const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const seed = deriveQDayPqSeed("qday1exampleaccount", mnemonic);
    assert.equal(seed.length, 32);
    assert.notDeepEqual(seed, deriveQDayPqSeed("qday1otheraccount", mnemonic));
    seed.fill(0);
    assert.throws(() => deriveQDayPqSeed("qday1exampleaccount", `${mnemonic} `), /normalized dedicated mnemonic/);
  });

  it("rejects malformed seeds and duplicate record identities", async () => {
    await assert.rejects(sealAudit(records, { chainId: 44005, vault: "0x1", seed: "0x12" }), /32-byte hexadecimal seed/);
    await assert.rejects(sealAudit([records[0], records[0]], { chainId: 44005, vault: "0x1" }), /Duplicate audit record/);
  });
});
