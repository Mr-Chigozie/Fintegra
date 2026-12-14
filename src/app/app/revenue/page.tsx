import type { SearchParams } from "@/components/ui";
import { PartyModule } from "../subledger/PartyModule";

export const metadata = { title: "Revenue & receivables" };
export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return <PartyModule side="revenue" searchParams={searchParams} />;
}
