import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { reportRange } from "@/lib/reports";
import { isoDate } from "@/lib/services/ledger";
import { CONSOLIDATED_REPORTS, consolidatedTable, type ConsolidatedReport } from "@/lib/reporting/consolidated";
import type { ReportTable } from "@/lib/reporting/table";
import { Badge, Card, Empty, Field, Flash, PageHeader, fmtDate, sp, type SearchParams } from "@/components/ui";
import { PrintButton, SubmitButton } from "@/components/client";
import { ModuleOff, Tabs } from "@/components/enterprise";
import { ExportLinks, RangeForm, ReportTableView } from "@/components/report-table";
import { groupAction } from "../../v3-actions";

export const metadata = { title: "Consolidation group" };

const STATUS_COLOR = { ACTIVE: "green", INVITED: "amber", DECLINED: "red", REVOKED: "slate" } as const;

export default async function GroupPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const ctx = await requireTenant("consolidation.manage");
  if (!ctx.modules.has("consolidation")) return <><PageHeader title="Group consolidation" /><ModuleOff module="consolidation" /></>;
  const { id } = await params;
  const tid = ctx.tenant.id;
  const g = await db.consolidationGroup.findFirst({ where: { id, tenantId: tid }, include: { members: { include: { memberTenant: true }, orderBy: { createdAt: "asc" } }, adjustments: { orderBy: { date: "asc" } } } });
  if (!g) notFound();
  const q = await searchParams;
  const view = (sp(q.view) || "fp") as ConsolidatedReport | "setup";
  const range = reportRange(q, ctx.tenant.fyStartMonth);
  const layoutId = sp(q.layout);
  const layouts = await db.reportLayout.findMany({ where: { tenantId: tid, kind: "STATEMENT", active: true }, orderBy: { name: "asc" } });
  let table: ReportTable | null = null, error: string | null = null;
  if (view !== "setup" && view in CONSOLIDATED_REPORTS && (view !== "layout" || layoutId)) {
    try { table = await consolidatedTable(tid, g.id, view, range, layoutId || undefined); } catch (e) { error = (e as Error).message; }
  }
  const base = `/app/consolidation/${g.id}`;
  const keep = `from=${range.fromStr}&to=${range.toStr}`;
  const tabs: [string, string][] = [
    [`${base}?view=fp&${keep}`, "Financial position"], [`${base}?view=is&${keep}`, "Profit or loss"],
    [`${base}?view=tb&${keep}`, "Worksheet"], [`${base}?view=layout&${keep}`, "Custom layout"], [`${base}?view=setup`, "Members and adjustments"],
  ];
  const current = view === "setup" ? `${base}?view=setup` : `${base}?view=${view}&${keep}`;
  const full = ctx.access.level === "FULL";
  const query = `report=group-${view}&group=${g.id}&from=${range.fromStr}&to=${range.toStr}${layoutId ? `&layout=${layoutId}` : ""}`;
  const active = g.members.filter((m) => m.status === "ACTIVE");

  return (
    <>
      <PageHeader title={g.name} subtitle={`${ctx.tenant.name} (parent) and ${active.length} subsidiary(ies) · presented in ${g.currency}`}
        actions={<><Link href="/app/consolidation" className="btn-secondary">All groups</Link>{table && <><ExportLinks ctx={ctx} query={query} /><PrintButton /></>}</>} />
      <Tabs tabs={tabs} current={current} />
      <Flash searchParams={searchParams} />

      {view !== "setup" && (
        <>
          <div className="mb-4">
            <RangeForm from={range.fromStr} to={range.toStr} asAt={view === "fp"} extra={<>
              <input type="hidden" name="view" value={view} />
              {view === "layout" && (
                <label><span className="label">Layout</span>
                  <select name="layout" defaultValue={layoutId} className="input"><option value="">Choose…</option>{layouts.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
                </label>
              )}
            </>} />
          </div>
          {view === "layout" && !layoutId && <Card><p className="text-sm text-slate-600">Choose a statement layout from the report designer to run it on the consolidated ledger. {layouts.length === 0 && <Link className="link" href="/app/reports/designer">Create one</Link>}</p></Card>}
          {error && <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
          {table && <ReportTableView t={table} company={g.name} />}
        </>
      )}

      {view === "setup" && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <Card title="Companies" pad={false}>
              <table className="table">
                <thead><tr><th>Company</th><th>Currency</th><th className="text-right">Ownership</th><th>Status</th><th /></tr></thead>
                <tbody>
                  <tr><td>{ctx.tenant.name} <span className="text-xs text-slate-500">(parent)</span></td><td>{ctx.tenant.baseCurrency}</td><td className="num">100%</td><td><Badge color="green">Parent</Badge></td><td /></tr>
                  {g.members.map((m) => (
                    <tr key={m.id} className={m.status === "ACTIVE" || m.status === "INVITED" ? "" : "opacity-60"}>
                      <td>{m.memberTenant.name} <span className="font-mono text-xs text-slate-500">{m.memberTenant.slug}</span></td><td>{m.memberTenant.baseCurrency}</td>
                      <td className="num">{m.ownershipBp / 100}%</td>
                      <td><Badge color={STATUS_COLOR[m.status as keyof typeof STATUS_COLOR] ?? "slate"}>{m.status === "INVITED" ? "Awaiting acceptance" : m.status.toLowerCase()}</Badge>{m.decidedAt && <div className="text-xs text-slate-500">{fmtDate(m.decidedAt)}</div>}</td>
                      <td className="text-right">{full && (m.status === "ACTIVE" || m.status === "INVITED") && (
                        <form action={groupAction}><input type="hidden" name="groupId" value={g.id} /><input type="hidden" name="intent" value="remove" /><input type="hidden" name="memberId" value={m.id} /><SubmitButton className="btn-secondary btn-sm">Remove</SubmitButton></form>
                      )}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="p-4 text-xs text-slate-500">Subsidiaries in another currency are translated with rates recorded under Treasury → Foreign exchange in this (parent) company: balance sheet at the closing rate, profit or loss at the average of rates in the period; the difference goes to the translation reserve. Where ownership is below 100%, the outside share of equity and profit is shown as non-controlling interests.</p>
            </Card>
            <Card title="Top-side adjustments" pad={false}>
              {g.adjustments.length === 0 ? <Empty>None. Use these for the investment elimination, goodwill, fair-value or other group-only entries.</Empty> : (
                <table className="table">
                  <thead><tr><th>Date</th><th>Description</th><th>Lines</th><th /></tr></thead>
                  <tbody>
                    {g.adjustments.map((a) => (
                      <tr key={a.id}><td>{fmtDate(a.date)}</td><td>{a.description}</td>
                        <td className="font-mono text-xs">{(a.lines as { accountCode: string; debit: string; credit: string }[]).map((l, i) => <div key={i}>{l.accountCode} Dr {l.debit} Cr {l.credit}</div>)}</td>
                        <td className="text-right">{full && <form action={groupAction}><input type="hidden" name="groupId" value={g.id} /><input type="hidden" name="intent" value="deleteAdjustment" /><input type="hidden" name="adjustmentId" value={a.id} /><SubmitButton className="btn-secondary btn-sm">Delete</SubmitButton></form>}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>
          {full && (
            <div className="space-y-6">
              <Card title="Invite a subsidiary">
                <form action={groupAction} className="space-y-3">
                  <input type="hidden" name="groupId" value={g.id} /><input type="hidden" name="intent" value="invite" />
                  <Field label="Company code" hint="Shown to its administrator under Group consolidation"><input name="slug" required className="input font-mono" /></Field>
                  <Field label="Group ownership %"><input name="ownership" defaultValue="100" className="input text-right" /></Field>
                  <SubmitButton>Send invitation</SubmitButton>
                </form>
              </Card>
              <Card title="Intercompany elimination">
                <form action={groupAction} className="space-y-3">
                  <input type="hidden" name="groupId" value={g.id} /><input type="hidden" name="intent" value="eliminations" />
                  <Field label="Account codes" hint="Balances on these codes in every company are removed; any amount left over is shown as unreconciled."><input name="eliminationCodes" defaultValue={g.eliminationCodes.join(", ")} className="input" /></Field>
                  <SubmitButton className="btn-secondary">Save</SubmitButton>
                </form>
              </Card>
              <Card title="Add top-side adjustment">
                <form action={groupAction} className="space-y-3">
                  <input type="hidden" name="groupId" value={g.id} /><input type="hidden" name="intent" value="adjustment" />
                  <Field label="Date"><input type="date" name="date" defaultValue={isoDate(new Date())} className="input" /></Field>
                  <Field label="Description"><input name="description" required className="input" placeholder="Eliminate investment in subsidiary" /></Field>
                  <Field label="Lines" hint="One per line: account code, debit, credit (parent's chart of accounts). Must balance."><textarea name="lines" rows={4} required className="input font-mono text-xs" placeholder={"3000,5000000,0\n1500,0,5000000"} /></Field>
                  <SubmitButton className="btn-secondary">Add adjustment</SubmitButton>
                </form>
              </Card>
            </div>
          )}
        </div>
      )}
    </>
  );
}
