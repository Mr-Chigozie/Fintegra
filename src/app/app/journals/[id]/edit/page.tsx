import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { isoDate } from "@/lib/services/ledger";
import { PageHeader } from "@/components/ui";
import { JournalForm } from "@/components/JournalForm";
import { journalFormOptions } from "../../form-options";

export const metadata = { title: "Edit draft" };

export default async function EditJournal({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireTenant("journal.create");
  const j = await db.journalEntry.findFirst({ where: { id, tenantId: ctx.tenant.id }, include: { lines: { orderBy: { lineNo: "asc" } } } });
  if (!j) notFound();
  if (j.status === "POSTED") redirect(`/app/journals/${id}?error=` + encodeURIComponent("Posted journals cannot be edited. Reverse it instead."));
  const opts = await journalFormOptions(ctx);
  const amt = (v: { toString(): string }) => (Number(v.toString()) === 0 ? "" : v.toString());
  return (
    <>
      <PageHeader title={`Edit ${j.number}`} subtitle={j.status === "PENDING_APPROVAL" ? "Saving will withdraw this entry from approval and return it to draft." : undefined} />
      <JournalForm
        {...opts}
        id={j.id}
        initial={{
          date: isoDate(j.date), reference: j.reference ?? "", description: j.description, source: j.source,
          lines: j.lines.map((l) => ({
            accountId: l.accountId, description: l.description ?? "", debit: amt(l.debit), credit: amt(l.credit),
            branchId: l.branchId ?? "", departmentId: l.departmentId ?? "", costCentreId: l.costCentreId ?? "",
          })),
        }}
      />
    </>
  );
}
