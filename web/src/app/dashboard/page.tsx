import { loadInitial } from "@/lib/initial";
import { Dashboard } from "../Dashboard";

export const revalidate = 20;

export default async function Page() {
  return <Dashboard initial={await loadInitial({ dashboard: true })} />;
}
