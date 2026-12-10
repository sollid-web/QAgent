import { loadInitial } from "@/lib/initial";
import { HomeLanding } from "@/components/HomeLanding";

export const revalidate = 20;

export default async function Page() {
  const initial = await loadInitial({ snapshot: true });
  const payments = (initial.invoices ?? [])
    .filter((invoice) => invoice.status === "paid")
    .sort((a, b) => b.id - a.id)
    .slice(0, 3)
    .map((invoice) => ({
      id: invoice.id,
      payee: invoice.payee_name,
      amount: invoice.amountFormatted,
      status: invoice.status,
    }));

  return (
    <HomeLanding
      snapshot={{
        free: initial.evidence?.vault.balances?.free,
        reserved: initial.evidence?.vault.balances?.reservedForVouchers,
        payments,
      }}
    />
  );
}
