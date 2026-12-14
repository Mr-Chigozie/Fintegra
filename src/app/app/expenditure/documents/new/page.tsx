import type { SearchParams } from "@/components/ui";
import { NewDocumentPage } from "../../../subledger/Documents";

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return <NewDocumentPage side="expenditure" searchParams={searchParams} />;
}
