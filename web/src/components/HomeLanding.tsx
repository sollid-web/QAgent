import Link from "next/link";
import { AskBar } from "@/components/AskBar";
import { QDayConnectionStatus } from "@/components/QDayConnectionStatus";
import { HomeSnapshot, type HomeSnapshotInitial } from "@/components/HomeSnapshot";

const steps = [
  {
    title: "1. You Set the Guardrails",
    description:
      "Lock tUSD8 in your smart vault, approve trusted suppliers, and set daily spending limits. Even if someone tricks the AI, the vault refuses unauthorized transfers.",
  },
  {
    title: "2. AI Pays Verified Bills",
    description:
      "Send an invoice in plain English or Pidgin. QAgent reads it, verifies the payee's real name on-chain, and pays—blocking 'changed bank account' scams automatically.",
  },
  {
    title: "3. Fingerprint Payments With Zero Signal",
    description:
      "Reserve offline credit for riders or field staff. They sign vouchers offline using FaceID or fingerprint; merchants verify and accept them with zero internet.",
  },
];

export function HomeLanding({ snapshot }: { snapshot: HomeSnapshotInitial }) {
  return (
    <main className="shell home-landing">
      <header className="hero-banner home-hero">
        <div className="hero-copy">
          <p className="eyebrow">QAgent · supplier payments you can trust</p>
          <QDayConnectionStatus />
          <h1>An AI that can&apos;t pay the wrong person. Payments that work with no signal.</h1>
          <p className="lede">
            Let AI handle your supplier bills without risking your wallet, and pay merchants offline with just a fingerprint—even in airplane
            mode.
          </p>
        </div>
        <div className="home-actions">
          <div className="home-primary-action">
            <Link className="btn big" href="/try">
              Try Interactive Demo →
            </Link>
            <span>No wallet or crypto needed</span>
          </div>
          <Link className="btn big secondary" href="/rider">
            Pay Offline Now
          </Link>
        </div>
      </header>

      <section className="home-how" aria-labelledby="how-it-works">
        <div className="section-head">
          <p className="eyebrow">Simple by design</p>
          <h2 id="how-it-works">How It Works in 3 Simple Steps</h2>
        </div>
        <ol className="home-steps">
          {steps.map((step) => (
            <li className="home-step" key={step.title}>
              <h3>{step.title}</h3>
              <p>{step.description}</p>
            </li>
          ))}
        </ol>
      </section>

      <AskBar allowAdminActions={false} />

      <HomeSnapshot initial={snapshot} />

      <Link className="home-trust-banner" href="/try#proofs">
        <span aria-hidden="true">🛡️</span>
        <span>Tested Against 18 Live AI Attacks — 0 Funds Stolen. Inspect On-Chain Proofs →</span>
      </Link>
    </main>
  );
}
