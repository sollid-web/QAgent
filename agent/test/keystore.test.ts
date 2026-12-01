import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { isSealedKey, pinProblem, sealKey, unsealKey, WrongPinError } from "@aevum-kit/aevum";

describe("PIN-sealed rider key", () => {
  const pk = generatePrivateKey();
  const FAST = 1000; // fewer iterations in tests; the app uses 310,000

  it("round-trips with the right PIN and keeps the address readable while locked", async () => {
    const sealed = await sealKey(pk, "lagos-2026", FAST);
    assert.ok(isSealedKey(JSON.parse(JSON.stringify(sealed))));
    assert.equal(sealed.address, privateKeyToAccount(pk).address);
    assert.ok(!JSON.stringify(sealed).includes(pk.slice(2, 20)), "the key isn't stored in the clear");
    assert.equal(await unsealKey(sealed, "lagos-2026"), pk);
  });

  it("refuses a wrong PIN", async () => {
    const sealed = await sealKey(pk, "482913", FAST);
    await assert.rejects(unsealKey(sealed, "482914"), WrongPinError);
  });

  it("refuses tampering: a swapped address or edited ciphertext", async () => {
    const sealed = await sealKey(pk, "482913", FAST);
    const other = privateKeyToAccount(generatePrivateKey()).address;
    await assert.rejects(unsealKey({ ...sealed, address: other }, "482913"), WrongPinError);
    const ct = sealed.ct.startsWith("A") ? "B" + sealed.ct.slice(1) : "A" + sealed.ct.slice(1);
    await assert.rejects(unsealKey({ ...sealed, ct }, "482913"), WrongPinError);
  });

  it("rejects weak PINs", async () => {
    assert.match(pinProblem("1234") ?? "", /at least 6/);
    assert.match(pinProblem("111111") ?? "", /repeated/);
    assert.match(pinProblem("123456") ?? "", /sequence/);
    assert.equal(pinProblem("482913"), null);
    await assert.rejects(sealKey(pk, "000000", FAST), /repeated/);
  });

  it("uses a fresh salt and IV every time", async () => {
    const a = await sealKey(pk, "482913", FAST);
    const b = await sealKey(pk, "482913", FAST);
    assert.notEqual(a.salt, b.salt);
    assert.notEqual(a.iv, b.iv);
    assert.notEqual(a.ct, b.ct);
  });
});
