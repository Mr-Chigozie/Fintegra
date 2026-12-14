import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { Card, Flash, PageHeader, type SearchParams } from "@/components/ui";
import { AccountForm } from "../AccountForm";

export const metadata = { title: "Edit account" };

export default async function EditAccount({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const ctx = await requireTenant("accounts.manage");
  const a = await db.account.findFirst({ where: { id, tenantId: ctx.tenant.id } });
  if (!a) notFound();
  const hasPostings = (await db.journalLine.count({ where: { tenantId: ctx.tenant.id, accountId: id } })) > 0;
  return (
    <>
      <PageHeader title={`${a.code} ${a.name}`} subtitle={hasPostings ? "This account has postings: its type cannot change. Deactivate it instead of deleting." : undefined} />
      <Flash searchParams={searchParams} />
      <div className="max-w-lg"><Card><AccountForm initial={{ ...a, hasPostings }} /></Card></div>
    </>
  );
}
