import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { reportRange } from "@/lib/reports";
import { mailConfigured } from "@/lib/mail";
import { statementOfAccount, statementOfAccountTable } from "@/lib/services/statements";
import { Card, Flash, PageHeader, sp, type SearchParams } from "@/components/ui";
import { PrintButton, SubmitButton } from "@/components/client";
import { ExportLinks, ReportTableView } from "@/components/report-table";
import { emailStatementAction } from "../v3-actions";

export const metadata = { title: "Statements of account" };

export default async function Statements({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  const customers = ctx.modules.has("receivables") && (ctx.permissions.has("revenue.manage") || ctx.permissions.has("reports.view"));
  const suppliers = ctx.modules.has("payables") && (ctx.permissions.has("expenditure.manage") || ctx.permissions.has("reports.view"));
  if (!customers && !suppliers) return <><PageHeader title="Statements of account" /><Card><p className="text-sm text-slate-600">You need access to revenue or expenditure to view statements of account.</p></Card></>;
  const q = await searchParams;
  const range = reportRange(q, ctx.tenant.fyStartMonth);
  const kinds = [...(customers ? ["CUSTOMER" as const] : []), ...(suppliers ? ["SUPPLIER" as const] : [])];
  const parties = await db.party.findMany({ where: { tenantId: ctx.tenant.id, kind: { in: kinds } }, orderBy: [{ kind: "asc" }, { code: "asc" }] });
  const partyId = sp(q.party);
  const party = parties.find((p) => p.id === partyId);
  const soa = party ? await statementOfAccount(ctx.tenant.id, party.id, range.from, range.to) : null;
  const canEmail = party && ctx.access.level === "FULL" && ctx.permissions.has(party.kind === "CUSTOMER" ? "revenue.manage" : "expenditure.manage");
  return (
    <>
      <PageHeader title="Statements of account" subtitle="Customer and supplier statements for any period, with running balance and ageing at the statement date."
        actions={soa ? <><ExportLinks ctx={ctx} query={`report=soa&party=${party!.id}&from=${range.fromStr}&to=${range.toStr}`} /><PrintButton /></> : undefined} />
      <Flash searchParams={searchParams} />
      <form className="no-print mb-4 flex flex-wrap items-end gap-2">
        <label className="min-w-72"><span className="label">Customer or supplier</span>
          <select name="party" defaultValue={partyId} className="input" required>
            <option value="">Choose…</option>
            {kinds.map((k) => (
              <optgroup key={k} label={k === "CUSTOMER" ? "Customers" : "Suppliers"}>
                {parties.filter((p) => p.kind === k).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label><span className="label">From</span><input type="date" name="from" defaultValue={range.fromStr} className="input" /></label>
        <label><span className="label">To</span><input type="date" name="to" defaultValue={range.toStr} className="input" /></label>
        <button className="btn-secondary">Show</button>
      </form>
      {soa && (
        <div className="grid gap-6 xl:grid-cols-4">
          <div className="xl:col-span-3"><ReportTableView t={statementOfAccountTable(soa, range.from, range.to, ctx.tenant.baseCurrency)} company={ctx.tenant.legalName || ctx.tenant.name} /></div>
          {canEmail && (
            <Card title="Email this statement">
              <form action={emailStatementAction} className="space-y-2">
                <input type="hidden" name="party" value={party!.id} /><input type="hidden" name="from" value={range.fromStr} /><input type="hidden" name="to" value={range.toStr} />
                <input name="email" type="email" defaultValue={party!.email ?? ""} placeholder="Email address" className="input" />
                <SubmitButton>Send PDF</SubmitButton>
              </form>
              {!mailConfigured() && <p className="mt-2 text-xs text-amber-700">Email is not configured on this server (SMTP_URL, MAIL_FROM). Download the PDF instead.</p>}
            </Card>
          )}
        </div>
      )}
    </>
  );
}
