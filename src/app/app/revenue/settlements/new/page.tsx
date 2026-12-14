import type { SearchParams } from "@/components/ui";
import { NewSettlementPage } from "../../../subledger/Settlements";

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return <NewSettlementPage side="revenue" searchParams={searchParams} />;
}
