import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { MODULES, ALWAYS_ON } from "@/lib/modules";
import { CURRENCIES } from "@/lib/reference";
import { Card, Field, Flash, PageHeader, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { savePlanAction } from "../../actions";

export const metadata = { title: "Edit plan" };

export default async function PlanEdit({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  await requirePlatformUser(["SUPER_ADMIN"]);
  const { id } = await params;
  const p = id === "new" ? null : await db.plan.findUnique({ where: { id } });
  if (id !== "new" && !p) notFound();
  const v = (x: unknown) => (x === null || x === undefined ? "" : String(x));
  return (
    <>
      <PageHeader title={p ? `Edit plan: ${p.name}` : "New plan"} />
      <Flash searchParams={searchParams} />
      <form action={savePlanAction} className="max-w-4xl space-y-6">
        {p && <input type="hidden" name="id" value={p.id} />}
        <Card title="Plan">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Name"><input name="name" required defaultValue={p?.name} className="input" /></Field>
            <Field label="Code"><input name="code" required defaultValue={p?.code} className="input font-mono" /></Field>
            <Field label="Display order"><input name="sortOrder" type="number" defaultValue={v(p?.sortOrder ?? 10)} className="input" /></Field>
            <Field label="Description" className="sm:col-span-3"><input name="description" defaultValue={p?.description ?? ""} className="input" /></Field>
          </div>
        </Card>
        <Card title="Rates">
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Currency"><select name="currency" defaultValue={p?.currency ?? "NGN"} className="input">{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Monthly price"><input name="monthlyPrice" required defaultValue={v(p?.monthlyPrice)} className="input" /></Field>
            <Field label="Quarterly price"><input name="quarterlyPrice" required defaultValue={v(p?.quarterlyPrice)} className="input" /></Field>
            <Field label="Annual price"><input name="annualPrice" required defaultValue={v(p?.annualPrice)} className="input" /></Field>
          </div>
        </Card>
        <Card title="Limits (leave blank for unlimited)">
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Max users"><input name="maxUsers" type="number" min={0} defaultValue={v(p?.maxUsers)} className="input" /></Field>
            <Field label="Max branches"><input name="maxBranches" type="number" min={0} defaultValue={v(p?.maxBranches)} className="input" /></Field>
            <Field label="Storage (MB)"><input name="storageMb" type="number" min={0} defaultValue={v(p?.storageMb)} className="input" /></Field>
            <Field label="Free trial (days)"><input name="trialDays" type="number" min={0} defaultValue={v(p?.trialDays ?? 14)} className="input" /></Field>
          </div>
        </Card>
        <Card title="Modules">
          <div className="grid gap-2 sm:grid-cols-2">
            {MODULES.map((m) => {
              const locked = ALWAYS_ON.includes(m.key);
              return (
                <label key={m.key} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name={`mod:${m.key}`} defaultChecked={locked || p?.modules.includes(m.key)} disabled={locked} className="mt-1" />
                  <span><b>{m.name}</b>{locked && " (always on)"}<br /><span className="text-xs text-slate-500">{m.description}</span></span>
                </label>
              );
            })}
          </div>
        </Card>
        <Card title="Visibility">
          <div className="space-y-2 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" name="isActive" defaultChecked={p?.isActive ?? true} /> Active (can be assigned)</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="isPublic" defaultChecked={p?.isPublic ?? true} /> Public (shown on pricing page and self-service sign-up)</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="isCustom" defaultChecked={p?.isCustom ?? false} /> Custom pricing (“Contact sales”, priced per contract)</label>
          </div>
        </Card>
        <SubmitButton>Save plan</SubmitButton>
      </form>
    </>
  );
}
