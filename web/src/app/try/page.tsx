import { ProofScorecard } from "@/components/ProofScorecard";
import { loadInitial } from "@/lib/initial";
import { TryClient } from "./TryClient";

export const revalidate = 20;

export default async function Page() {
  const { evidence, at } = await loadInitial();
  return <TryClient scorecard={<ProofScorecard initial={evidence} at={at} />} />;
}
