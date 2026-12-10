"use client";

import Link from "next/link";
import { useAgent, useVault, fmt, toUnits, type AgentInvoice } from "@/lib/qagent";

export type HomeSnapshotInitial = {
  free?: string;
  reserved?: string;
  payments: { id: number; payee: string; amount: string; status: string }[];
};

function units(value: string | undefined) {
  if (value === undefined) return undefined;
  try {
    return toUnits(value);
  } catch {
    return undefined;
  }
}

function recentPaid(invoices: AgentInvoice[]) {
  return invoices
    .filter((invoice) => invoice.status === "paid")
    .slice()
    .sort((a, b) => b.id - a.id)
    .slice(0, 3)
    .map((invoice) => ({
      id: invoice.id,
      payee: invoice.payee_name,
      amount: invoice.amountFormatted,
      status: invoice.status,
    }));
}

function money(amount: string) {
  const value = Number(amount);
  return Number.isFinite(value)
    ? new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(value)
    : "—";
}

export function HomeSnapshot({ initial }: { initial: HomeSnapshotInitial }) {
  const vault = useVault();
  const invoices = useAgent<AgentInvoice[]>("/api/invoices", 15_000);
  const free = vault.free ?? units(initial.free);
  const reserved = vault.reserved ?? units(initial.reserved);
  const payments = invoices.data ? recentPaid(invoices.data) : initial.payments;

  return (
    <section className="home-snapshot" aria-labelledby="vault-snapshot-title">
      <header className="home-snapshot-head">
        <div>
          <p className="eyebrow">Live vault snapshot</p>
          <h2 id="vault-snapshot-title">Your money, at a glance</h2>
        </div>
        <Link href="/dashboard">Owner dashboard →</Link>
      </header>

      <div className="home-balances">
        <div className="home-balance">
          <span>Available balance</span>
          <strong>{fmt(free)} <small>tUSD8</small></strong>
        </div>
        <div className="home-balance reserved">
          <span>Reserved offline credit</span>
          <strong>{fmt(reserved)} <small>tUSD8</small></strong>
        </div>
      </div>

      <div className="home-payments">
        <h3>Recent payments</h3>
        {payments.length > 0 ? (
          <ul>
            {payments.map((payment) => (
              <li key={payment.id}>
                <div className="home-payment-copy">
                  <strong>{payment.payee}</strong>
                  <span>{money(payment.amount)} tUSD8</span>
                </div>
                <span className="status paid">Paid</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="home-empty">No completed payments yet.</p>
        )}
        <Link href="/activity">View full history →</Link>
      </div>
    </section>
  );
}
