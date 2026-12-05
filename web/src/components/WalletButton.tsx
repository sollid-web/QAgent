"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import { useEffect, useState } from "react";
import { walletConnectProjectId } from "@/lib/env";

/**
 * A phone browser like Chrome has no wallet inside it, and without a WalletConnect project id the
 * usual "Connect" can't reach the wallet app either. Then we offer to open this page inside the
 * wallet app's own browser, where connecting works.
 */
export function WalletButton() {
  const [noWallet, setNoWallet] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    setNoWallet(mobile && !("ethereum" in window) && !walletConnectProjectId);
  }, []);

  if (!noWallet) {
    return <ConnectButton label="Connect" chainStatus="icon" showBalance={false} accountStatus={{ smallScreen: "avatar", largeScreen: "address" }} />;
  }
  const here = typeof window === "undefined" ? "" : window.location.href;
  const host = typeof window === "undefined" ? "" : window.location.host + window.location.pathname + window.location.search;
  return (
    <>
      <button type="button" className="btn small" onClick={() => setOpen(true)}>
        Connect
      </button>
      {open && (
        <div className="sheet-backdrop tx" onClick={() => setOpen(false)}>
          <div className="sheet tx-sheet" role="dialog" aria-label="Connect a wallet" onClick={(e) => e.stopPropagation()}>
            <div className="grabber" aria-hidden="true" />
            <h2>Connect a wallet</h2>
            <p className="sub">This browser has no wallet in it. Open QAgent inside your wallet app&apos;s browser, then tap Connect there.</p>
            <div className="form">
              <a className="btn" href={`https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(here)}`}>
                Open in Trust Wallet
              </a>
              <a className="btn secondary" href={`https://metamask.app.link/dapp/${host}`}>
                Open in MetaMask
              </a>
              <button type="button" className="btn ghost small" onClick={() => setOpen(false)}>
                Not now
              </button>
            </div>
            <p className="faint" style={{ marginTop: 10 }}>
              Paying, getting paid and Try it don&apos;t need a wallet. Only the owner&apos;s actions do.
            </p>
          </div>
        </div>
      )}
    </>
  );
}
