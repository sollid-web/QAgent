"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAccount } from "wagmi";
import { networks, repoUrl } from "@/lib/env";
import { useEffect, useState } from "react";
import { GitHubIcon } from "./Icons";
import { WalletButton } from "./WalletButton";
import { NetworkTrouble } from "./NetworkTrouble";
import { OutdatedVault } from "./OutdatedVault";
import { useNetwork } from "@/lib/network";

const links = [
  { href: "/", label: "Home" },
  { href: "/try", label: "Try it" },
  { href: "/dashboard", label: "Dashboard" },
  { href: "/rules", label: "Rules" },
  { href: "/rider", label: "Rider" },
  { href: "/merchant", label: "Merchant" },
  { href: "/activity", label: "Activity" },
  { href: "/docs", label: "Docs" },
];

/** Phone navigation: the four things people come to do, plus everything else under More. */
const tabs = [
  { href: "/", label: "Home", icon: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" },
  { href: "/try", label: "Try it", icon: "M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.3l6.1-.7z" },
  { href: "/rider", label: "Pay", icon: "M4 7h16v11H4zM4 11h16M8 15h3" },
  { href: "/merchant", label: "Get paid", icon: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2" },
];
const more = [
  { href: "/dashboard", label: "Dashboard", note: "Balances, bills and owner controls" },
  { href: "/rules", label: "Rules", note: "Payees, limits and voucher lines (owner)" },
  { href: "/activity", label: "Activity", note: "Everything the vault did on-chain" },
  { href: "/evidence", label: "Evidence", note: "Invoices paid and refused, vouchers, uptime" },
  { href: "/docs", label: "Docs", note: "How it works, security and tests" },
];

function TabBar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));
  const moreActive = more.some((m) => isActive(m.href));
  return (
    <>
      {open && (
        <div className="sheet-backdrop" onClick={() => setOpen(false)}>
          <nav className="sheet" aria-label="More" onClick={(e) => e.stopPropagation()}>
            {more.map((m) => (
              <Link key={m.href} href={m.href} className="sheet-item" aria-current={isActive(m.href) ? "page" : undefined}>
                <strong>{m.label}</strong>
                <span>{m.note}</span>
              </Link>
            ))}
            <a className="sheet-item" href={repoUrl} target="_blank" rel="noreferrer">
              <strong>GitHub</strong>
              <span>Source code, tests and security review</span>
            </a>
          </nav>
        </div>
      )}
      <nav className="tabbar" aria-label="Main">
        {tabs.map((t) => (
          <Link key={t.href} href={t.href} aria-current={isActive(t.href) ? "page" : undefined}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
              <path d={t.icon} />
            </svg>
            <span>{t.label}</span>
          </Link>
        ))}
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-current={moreActive ? "page" : undefined}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="1.8" />
            <circle cx="12" cy="12" r="1.8" />
            <circle cx="19" cy="12" r="1.8" />
          </svg>
          <span>More</span>
        </button>
      </nav>
    </>
  );
}

export function Header() {
  const pathname = usePathname();
  const { isConnected, chainId } = useAccount();
  const { net, select, switchingTo, switchError, walletChainId } = useNetwork();
  const actualChain = walletChainId ?? chainId;
  const wrongNetwork = isConnected && actualChain !== net.chain.id && !switchingTo;

  return (
    <>
      <header className="topbar">
        <div className="shell">
          <Link href="/" className="brand">
            <span className="brand-mark" aria-hidden="true" />
            <span className="brand-name">QAgent</span>
          </Link>
          <nav className="nav" aria-label="Main">
            {links.map((l) => {
              const active = l.href === "/" ? pathname === "/" : pathname.startsWith(l.href);
              return (
                <Link key={l.href} href={l.href} aria-current={active ? "page" : undefined}>
                  {l.label}
                </Link>
              );
            })}
          </nav>
          <div className="topbar-end">
            <a className="gh-link" href={repoUrl} target="_blank" rel="noreferrer" title="Source code on GitHub">
              <GitHubIcon />
              <span>GitHub</span>
            </a>
            {networks.length > 1 && (
              <div className="net-switch" role="radiogroup" aria-label="Network">
                {networks.map((n) => (
                  <button
                    key={n.key}
                    type="button"
                    role="radio"
                    aria-checked={n.key === net.key}
                    disabled={Boolean(switchingTo)}
                    title={`${n.chain.name} · chain ${n.chain.id}`}
                    onClick={() => select(n.key)}
                  >
                    <span className={`net-dot ${n.key}`} aria-hidden="true" />
                    {n.label}
                  </button>
                ))}
              </div>
            )}
            <WalletButton />
          </div>
        </div>
      </header>
      <nav className="desktop-sidebar" aria-label="Workspace">
        <div className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true" />
          <span>Workspace</span>
        </div>
        {links.map((l) => {
          const active = l.href === "/" ? pathname === "/" : pathname.startsWith(l.href);
          return (
            <Link key={l.href} href={l.href} aria-current={active ? "page" : undefined}>
              <span className="sidebar-indicator" aria-hidden="true" />
              {l.label}
            </Link>
          );
        })}
        <div className="sidebar-foot">QDAY AEVUM · TESTNET</div>
      </nav>
      <TabBar />
      {switchingTo && (
        <div className="banner info" role="status">
          <div className="shell">
            <span>
              Confirm the switch to <strong>{switchingTo.chain.name}</strong> in your wallet. If no window opened, click the wallet icon in your
              browser toolbar.
            </span>
          </div>
        </div>
      )}
      {switchError && !switchingTo && (
        <div className="banner" role="alert">
          <div className="shell">
            <span>{switchError}</span>
          </div>
        </div>
      )}
      {!wrongNetwork && <NetworkTrouble />}
      {!wrongNetwork && <OutdatedVault />}
      {wrongNetwork && (
        <div className="banner switch-banner" role="alert">
          <div className="shell">
            <span>
              Your wallet is on another network{actualChain ? ` (chain ${actualChain})` : ""}. This app runs on{" "}
              <strong>
                {net.chain.name} ({net.chain.id})
              </strong>
              . One click adds it to your wallet if it isn&apos;t there yet.
            </span>
            <button type="button" className="btn big" onClick={() => select(net.key)}>
              {net.key === "aevum" ? "Switch to Aevum Testnet" : `Switch to ${net.label}`}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
