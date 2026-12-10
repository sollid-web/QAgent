"use client";

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="shell app-error" role="alert">
      <p className="eyebrow">Temporary loading issue</p>
      <h1>The live view could not be loaded.</h1>
      <p className="lede">Your wallet is not needed. Retry the read-only demo, or open the proof page directly.</p>
      <div className="row">
        <button type="button" className="btn" onClick={reset}>Retry</button>
        <a className="btn secondary" href="/try">Open wallet-free demo</a>
        <a className="btn secondary" href="/evidence">Open proof bundle</a>
      </div>
    </main>
  );
}
