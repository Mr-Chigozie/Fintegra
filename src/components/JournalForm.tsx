"use client";

import { useActionState, useMemo, useState } from "react";
import { useFormStatus } from "react-dom";
import { saveJournalAction } from "@/app/app/actions";
import { formatMoney, toMinor } from "@/lib/accounting/money";

interface Opt { id: string; code: string; name: string }
export interface LineState {
  accountId: string; description: string; debit: string; credit: string;
  branchId: string; departmentId: string; costCentreId: string;
}
interface Props {
  id?: string;
  accounts: (Opt & { type: string })[];
  branches: Opt[]; departments: Opt[]; costCentres: Opt[];
  showDimensions: boolean;
  sources: [string, string][];
  currency: string;
  canPost: boolean;
  requireApproval: boolean;
  initial: { date: string; reference: string; description: string; source: string; lines: LineState[] };
}

const blank = (): LineState => ({ accountId: "", description: "", debit: "", credit: "", branchId: "", departmentId: "", costCentreId: "" });
const safeMinor = (v: string) => { try { return toMinor(v || "0"); } catch { return null; } };

export function JournalForm(props: Props) {
  const [state, action] = useActionState(saveJournalAction, undefined);
  const [lines, setLines] = useState<LineState[]>(props.initial.lines.length ? props.initial.lines : [blank(), blank()]);
  const set = (i: number, patch: Partial<LineState>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const totals = useMemo(() => {
    let d = 0n, c = 0n, invalid = false;
    for (const l of lines) {
      const dm = safeMinor(l.debit), cm = safeMinor(l.credit);
      if (dm === null || cm === null) { invalid = true; continue; }
      d += dm; c += cm;
    }
    return { d, c, diff: d - c, invalid };
  }, [lines]);
  const balanced = !totals.invalid && totals.d > 0n && totals.diff === 0n;

  return (
    <form action={action} className="space-y-5">
      {props.id && <input type="hidden" name="id" value={props.id} />}
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />
      {state?.error && <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{state.error}</div>}

      <div className="card grid gap-4 p-4 sm:grid-cols-4">
        <label><span className="label">Date</span><input type="date" name="date" required defaultValue={props.initial.date} className="input" /></label>
        <label><span className="label">Type</span>
          <select name="source" defaultValue={props.initial.source} className="input">
            {props.sources.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="sm:col-span-2"><span className="label">Reference (document no.)</span><input name="reference" defaultValue={props.initial.reference} className="input" placeholder="e.g. invoice, receipt or voucher number" /></label>
        <label className="sm:col-span-4"><span className="label">Narration</span><input name="description" required defaultValue={props.initial.description} className="input" placeholder="What is this transaction?" /></label>
      </div>

      <div className="card overflow-x-auto">
        <table className="table min-w-[900px]">
          <thead>
            <tr>
              <th className="w-8">#</th><th className="w-72">Account</th><th>Line description</th>
              {props.showDimensions && <th className="w-36">Branch / Dept / Cost centre</th>}
              <th className="w-36 text-right">Debit</th><th className="w-36 text-right">Credit</th><th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="pt-4 text-slate-400">{i + 1}</td>
                <td>
                  <select value={l.accountId} onChange={(e) => set(i, { accountId: e.target.value })} className="input" aria-label={`Line ${i + 1} account`}>
                    <option value="">Select account…</option>
                    {props.accounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
                  </select>
                </td>
                <td><input value={l.description} onChange={(e) => set(i, { description: e.target.value })} className="input" aria-label={`Line ${i + 1} description`} /></td>
                {props.showDimensions && (
                  <td className="space-y-1">
                    {([["branchId", props.branches, "Branch"], ["departmentId", props.departments, "Dept"], ["costCentreId", props.costCentres, "Cost centre"]] as const).map(([k, opts, label]) =>
                      opts.length ? (
                        <select key={k} value={l[k]} onChange={(e) => set(i, { [k]: e.target.value })} className="input py-1 text-xs" aria-label={label}>
                          <option value="">{label}: —</option>
                          {opts.map((o) => <option key={o.id} value={o.id}>{o.code} {o.name}</option>)}
                        </select>
                      ) : null)}
                  </td>
                )}
                <td><input inputMode="decimal" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? "" : l.credit })} className={`input num ${safeMinor(l.debit) === null ? "border-red-400" : ""}`} aria-label={`Line ${i + 1} debit`} placeholder="0.00" /></td>
                <td><input inputMode="decimal" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? "" : l.debit })} className={`input num ${safeMinor(l.credit) === null ? "border-red-400" : ""}`} aria-label={`Line ${i + 1} credit`} placeholder="0.00" /></td>
                <td className="pt-3">
                  {lines.length > 2 && <button type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} className="btn-ghost btn-sm" aria-label={`Remove line ${i + 1}`}>✕</button>}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-slate-50 font-semibold">
              <td colSpan={props.showDimensions ? 4 : 3} className="px-3 py-2">
                <button type="button" onClick={() => setLines((ls) => [...ls, blank()])} className="btn-secondary btn-sm mr-3">+ Add line</button>
                {totals.invalid ? <span className="text-red-700">Amounts must be numbers with up to 2 decimals</span>
                  : balanced ? <span className="text-emerald-700">✓ Balanced</span>
                  : <span className="text-amber-700">Out of balance by {formatMoney(totals.diff < 0n ? -totals.diff : totals.diff, props.currency)}</span>}
              </td>
              <td className="num px-3 py-2">{formatMoney(totals.d, props.currency)}</td>
              <td className="num px-3 py-2">{formatMoney(totals.c, props.currency)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex flex-wrap gap-2">
        <Submit intent="draft" className="btn-secondary">Save draft</Submit>
        {(props.canPost || props.requireApproval) && (
          <Submit intent="post" className="btn-primary" disabled={!balanced}>
            {props.requireApproval ? "Save & submit for approval" : "Save & post to ledger"}
          </Submit>
        )}
      </div>
      <p className="text-xs text-slate-500">Posted entries are permanent. To correct a posted entry, reverse it and post a new one.</p>
    </form>
  );
}

function Submit({ intent, children, className, disabled }: { intent: string; children: React.ReactNode; className: string; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return <button type="submit" name="intent" value={intent} className={className} disabled={pending || disabled}>{pending ? "Working…" : children}</button>;
}
