import type { SearchParams } from "@/components/ui";
import { PartyModule } from "../subledger/PartyModule";

export const metadata = { title: "Expenditure & payables" };
export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return <PartyModule side="expenditure" searchParams={searchParams} />;
}
