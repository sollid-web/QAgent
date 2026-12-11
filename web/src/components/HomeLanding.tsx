import Link from "next/link";
import { AskBar } from "@/components/AskBar";
import { QDayConnectionStatus } from "@/components/QDayConnectionStatus";
import { HomeSnapshot, type HomeSnapshotInitial } from "@/components/HomeSnapshot";

const steps = [
  {
    title: "1. Reserve the merchant's money",
    description:
      "Lock a credit line for one shop. That tUSD8 stays reserved: the AI cannot spend it, and you cannot withdraw it, until the line ends.",
  },
  {
    title: "2. Pay with a fingerprint, offline",
    description:
      "A rider signs a voucher on their phone with Face ID or a fingerprint. No signal. The merchant checks it on their own phone and knows it cannot bounce.",
  },
  {
    title: "3. The AI pays the other bills",
    description:
      "Supplier invoices are read by the model, then refused on-chain unless the payee, the name and the caps all match. A fooled model cannot touch the reserved credit.",
  },
];

const contrasts = [
  {
    title: "Not another capped agent key",
    description:
      "Dozens of entries stop at a session key with a spend cap. That is table stakes. QAgent adds offline payments backed by credit reserved on-chain for each shop.",
  },
  {
    title: "The merchant is actually protected",
    description:
      "The line is reserved on-chain for that one shop. A look-alike name, a homoglyph, or a stolen agent key cannot redirect it.",
  },
  {
    title: "The refusals were mined",
    description:
      "Sixteen attacks were sent to the live vault and refused, including a UserOperation through QDay's bundler. The proofs are on /try.",
  },
];

export function HomeLanding({ snapshot }: { snapshot: HomeSnapshotInitial }) {
  return (
    <main className="shell home-landing">
      <header className="hero-banner home-hero">
        <div className="hero-copy">
          <p className="eyebrow">QAgent · payments that work with no signal</p>
          <QDayConnectionStatus />
          <h1>Pay when the network is down. The money is already reserved.</h1>
          <p className="lede">
            A rider signs with a fingerprint. The merchant accepts offline, because that tUSD8 cannot be spent by the AI or pulled back by
            the owner. The same vault pays supplier bills, and still says no when an invoice is a lie.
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
          <h2 id="how-it-works">How a payment survives a dead zone</h2>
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

      <section className="home-how" aria-labelledby="not-another-key">
        <div className="section-head">
          <p className="eyebrow">Where the field is crowded</p>
          <h2 id="not-another-key">What QAgent adds</h2>
        </div>
        <ol className="home-steps">
          {contrasts.map((item) => (
            <li className="home-step" key={item.title}>
              <h3>{item.title}</h3>
              <p>{item.description}</p>
            </li>
          ))}
        </ol>
      </section>

      <Link className="home-trust-banner" href="/try#proofs">
        <span aria-hidden="true">🛡️</span>
        <span>Fooled 9 times by poisoned invoices, refused all 9, paid attackers nothing. See the proofs →</span>
      </Link>
    </main>
  );
}
