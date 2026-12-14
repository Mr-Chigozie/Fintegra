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
      <PageHeader title="Data import and migration" subtitle="Bring master data, balances, documents and journals in from the previous system. Each file is checked in full; any bad row rejects the whole import. Existing records are left unchanged, and re-running a file skips what it already created." />
      <Flash searchParams={searchParams} />
      <Tabs current={`/app/import?kind=${kind}`} tabs={Object.entries(IMPORT_TEMPLATES).map(([k, v]) => [`/app/import?kind=${k}`, v.label.split(" (")[0]] as [string, string])} />
      <Card title={t.label}>
        <form action={importAction}><fieldset disabled={ctx.access.level !== "FULL"} className="space-y-3">
          <input type="hidden" name="kind" value={kind} />
          {kind === "opening" && <Field label="Opening balance date" className="max-w-xs"><input type="date" name="date" defaultValue={isoDate(new Date())} required className="input" /></Field>}
          {kind === "open_items" && <Field label="Cut-over date" hint="The date of your opening balances; items are posted on this date" className="max-w-xs"><input type="date" name="date" defaultValue={isoDate(new Date())} required className="input" /></Field>}
          {kind === "journals" && (
            <Field label="After import" className="max-w-md">
              <select name="mode" className="input">
                <option value="draft">Keep as drafts for review</option>
                {ctx.permissions.has("journal.post") && <option value="post">{ctx.tenant.requireApproval ? "Submit for approval" : "Post to the ledger"}</option>}
              </select>
            </Field>
          )}
          <Field label="CSV file" hint="Exported from Excel as CSV (UTF-8). Or paste the rows below instead."><input type="file" name="file" accept=".csv,text/csv" className="input" /></Field>
          <Field label="Or paste CSV (with header row)" hint={`Header: ${t.header}`}>
            <textarea name="csv" rows={10} className="input font-mono text-xs" placeholder={`${t.header}\n${t.example}`} />
          </Field>
          <SubmitButton>Import</SubmitButton>
        </fieldset></form>
        {kind === "accounts" && <p className="mt-3 text-xs text-slate-500">Types: ASSET, LIABILITY, EQUITY, INCOME, EXPENSE. Subtypes match the classifications on the chart of accounts page (e.g. CASH_AND_BANK, OPERATING_EXPENSE). A parent_code makes the parent a header account.</p>}
        {kind === "opening" && <p className="mt-3 text-xs text-slate-500">Creates a draft journal so it can be reviewed and approved before posting. Any difference between debits and credits goes to 3900 Opening Balance Equity. If you also import opening open items, leave Trade Receivables and Trade Payables out of this file: the open items create them customer by customer.</p>}
        {(kind === "invoices" || kind === "bills") && (
          <div className="mt-3 space-y-1 text-xs text-slate-500">
            <p>One row per line. Rows with the same <code>document_ref</code> become one {kind === "invoices" ? "invoice" : "bill"}; its {kind === "invoices" ? "customer" : "supplier"} and date must match on every line. {kind === "invoices" ? "Customers" : "Suppliers"} must exist first (import them on their tab).</p>
            <p>Each arrives as a <b>draft</b>, then follows your approval chain and posts to the ledger when submitted. Leave <code>due_date</code> blank to use the payment terms. <code>vat_percent</code> is e.g. 7.5 or blank for none.</p>
          </div>
        )}
        {kind === "open_items" && (
          <div className="mt-3 space-y-1 text-xs text-slate-500">
            <p>For moving from another system: one row per unpaid invoice (<code>INVOICE</code>) or bill (<code>BILL</code>) at the cut-over date, with the amount still outstanding.</p>
            <p>Each is posted on the cut-over date against <b>3900 Opening Balance Equity</b> (invoice: Dr receivables, Cr 3900; bill: Dr 3900, Cr payables), keeping its original number, date and due date. Customer and supplier balances, ageing and statements of account are then correct, and can be settled with normal receipts and payments.</p>
            <p><b>Leave Trade Receivables and Trade Payables out of your opening-balances file</b>, or they are counted twice.</p>
          </div>
        )}
        {kind === "journals" && (
          <div className="mt-3 space-y-1 text-xs text-slate-500">
            <p>One row per line. Rows with the same <code>journal_ref</code> form one journal, which must balance (total debits = total credits) and have one date. Each line has either a debit or a credit.</p>
            <p>Dates must fall in open periods. Department and branch codes are optional. Journals are recorded as manual journals with their reference, so you can trace them.</p>
          </div>
        )}
      </Card>
    </>
  );
}
