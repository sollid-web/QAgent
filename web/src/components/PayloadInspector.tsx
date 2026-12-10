"use client";

import {
  decodeWebAuthnSig,
  encodeVoucher,
  qagentVaultAbi,
  redeemArgs,
  verifyPasskeyVoucher,
  voucherDigest,
  voucherDomain,
  voucherMessage,
  voucherSigner,
  voucherTypes,
  type Voucher,
} from "@aevum-kit/aevum";
import { useEffect, useMemo, useState } from "react";
import { encodeFunctionData, type Address, type Hex } from "viem";

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);

/**
 * Everything inside one offline authorization, for anyone who wants to check it by hand:
 * the text in the QR code, what it decodes to, the exact EIP-712 data that was signed, its digest
 * (what QAgentVault.voucherDigest returns), who signed it, and the calldata a relayer submits.
 */
export function PayloadInspector({ voucher, passkey, open = false }: { voucher: Voucher; passkey?: { x: Hex; y: Hex }; open?: boolean }) {
  const data = useMemo(() => {
    const typed = {
      domain: voucherDomain(voucher.chainId, voucher.vault),
      types: voucherTypes,
      primaryType: "Voucher",
      message: voucherMessage(voucher),
    };
    return {
      code: encodeVoucher(voucher),
      typed,
      digest: voucherDigest(voucher),
      calldata: encodeFunctionData({ abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(voucher) }),
      webauthn: decodeWebAuthnSig(voucher.signature),
    };
  }, [voucher]);

  const [signer, setSigner] = useState<string>("…");
  useEffect(() => {
    let live = true;
    if (data.webauthn) {
      setSigner(
        passkey
          ? verifyPasskeyVoucher(voucher, passkey, window.location.origin)
            ? "Passkey (WebAuthn P-256): valid for this line's rider"
            : "Passkey (WebAuthn P-256): NOT valid for this line's rider"
          : "Passkey (WebAuthn P-256): checked against the line's registered passkey",
      );
      return;
    }
    voucherSigner(voucher)
      .then((a: Address) => live && setSigner(a))
      .catch(() => live && setSigner("Invalid signature"));
    return () => {
      live = false;
    };
  }, [voucher, passkey, data.webauthn]);

  return (
    <details className="more payload" open={open}>
      <summary>Inspect the raw payload</summary>
      <dl className="payload-list">
        <dt>Encoded (what the QR code holds)</dt>
        <dd>
          <pre>{data.code}</pre>
        </dd>
        <dt>Decoded</dt>
        <dd>
          <pre>{json(voucher)}</pre>
        </dd>
        <dt>EIP-712 typed data (what was signed)</dt>
        <dd>
          <pre>{json(data.typed)}</pre>
        </dd>
        <dt>Digest (QAgentVault.voucherDigest)</dt>
        <dd>
          <pre>{data.digest}</pre>
        </dd>
        <dt>Signer</dt>
        <dd>
          <pre>{signer}</pre>
        </dd>
        <dt>Calldata a relayer submits (QAgentVault.redeem)</dt>
        <dd>
          <pre>{data.calldata}</pre>
        </dd>
      </dl>
    </details>
  );
}
