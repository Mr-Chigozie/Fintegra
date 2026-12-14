import type { SearchParams } from "@/components/ui";
import { DocumentPage } from "../../../subledger/Documents";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  return <DocumentPage side="expenditure" id={(await params).id} searchParams={searchParams} />;
}
