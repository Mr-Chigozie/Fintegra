import { requireTenant } from "@/lib/context";
import { isoDate } from "@/lib/services/ledger";
import { IMPORT_TEMPLATES, type ImportKind } from "@/lib/services/import";
import { Card, Field, Flash, PageHeader, sp, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff, Tabs } from "@/components/enterprise";
import { importAction } from "../enterprise-actions";

export const metadata = { title: "Data import" };

export default async function Import({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("data.import");
  if (!ctx.modules.has("import")) return <><PageHeader title="Data import" /><ModuleOff module="import" /></>;
  const p = await searchParams;
  const kind = (sp(p.kind) in IMPORT_TEMPLATES ? sp(p.kind) : "accounts") as ImportKind;
  const t = IMPORT_TEMPLATES[kind];
  return (
    <>
      <PageHeader title="Data import and migration" subtitle="Bring master data and balances in from the previous system. Each file is checked in full; any bad row rejects the whole import. Existing records are left unchanged." />
      <Flash searchParams={searchParams} />
      <Tabs current={`/app/import?kind=${kind}`} tabs={Object.entries(IMPORT_TEMPLATES).map(([k, v]) => [`/app/import?kind=${k}`, v.label.split(" (")[0]] as [string, string])} />
      <Card title={t.label}>
        <form action={importAction}><fieldset disabled={ctx.access.level !== "FULL"} className="space-y-3">
          <input type="hidden" name="kind" value={kind} />
          {kind === "opening" && <Field label="Opening balance date" className="max-w-xs"><input type="date" name="date" defaultValue={isoDate(new Date())} required className="input" /></Field>}
          <Field label="CSV (with header row)" hint={`Header: ${t.header}`}>
            <textarea name="csv" rows={12} required className="input font-mono text-xs" placeholder={`${t.header}\n${t.example}`} />
          </Field>
          <SubmitButton>Import</SubmitButton>
        </fieldset></form>
        {kind === "accounts" && <p className="mt-3 text-xs text-slate-500">Types: ASSET, LIABILITY, EQUITY, INCOME, EXPENSE. Subtypes match the classifications on the chart of accounts page (e.g. CASH_AND_BANK, OPERATING_EXPENSE). A parent_code makes the parent a header account.</p>}
        {kind === "opening" && <p className="mt-3 text-xs text-slate-500">Creates a draft journal so it can be reviewed and approved before posting. Any difference between debits and credits goes to 3900 Opening Balance Equity.</p>}
      </Card>
    </>
  );
}
