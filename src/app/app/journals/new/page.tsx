import { redirect } from "next/navigation";
import { requireTenant } from "@/lib/context";
import { isoDate } from "@/lib/services/ledger";
import { PageHeader } from "@/components/ui";
import { JournalForm } from "@/components/JournalForm";
import { journalFormOptions } from "../form-options";

export const metadata = { title: "New journal entry" };

export default async function NewJournal() {
  const ctx = await requireTenant("journal.create");
  if (ctx.access.level !== "FULL") redirect("/app/journals?error=" + encodeURIComponent(ctx.access.reason));
  const opts = await journalFormOptions(ctx);
  return (
    <>
      <PageHeader title="New journal entry" subtitle="Debits must equal credits before the entry can be posted." />
      <JournalForm {...opts} initial={{ date: isoDate(new Date()), reference: "", description: "", source: "MANUAL", lines: [] }} />
    </>
  );
}
