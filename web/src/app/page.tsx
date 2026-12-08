import { loadInitial } from "@/lib/initial";
import { Dashboard } from "./Dashboard";

// Rebuilt at most every 20 s from the agent's evidence, so the first paint shows live balances, not dashes.
export const revalidate = 20;

export default async function Page() {
  return <Dashboard initial={await loadInitial({ dashboard: true })} />;
}
