import type { SearchParams } from "@/components/ui";
import { SettlementPage } from "../../../subledger/Settlements";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  return <SettlementPage side="expenditure" id={(await params).id} searchParams={searchParams} />;
}
