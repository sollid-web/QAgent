import { loadInitial } from "@/lib/initial";
import { EvidenceClient } from "./EvidenceClient";

// Rebuilt at most every 20 s from the agent's evidence, so the first paint shows it, not "Loading…".
export const revalidate = 20;

export default async function Page() {
  const { evidence, at } = await loadInitial();
  return <EvidenceClient initial={evidence} at={at} />;
}
