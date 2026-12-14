import { db } from "@/lib/db";
import { requirePlatformUser } from "@/lib/context";
import { BUSINESS_TYPES, CURRENCIES, MONTH_NAMES } from "@/lib/reference";
import { Card, Field, Flash, PageHeader, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { createTenantAction } from "../../actions";

export const metadata = { title: "New company" };

export default async function NewTenant({ searchParams }: { searchParams: SearchParams }) {
  await requirePlatformUser(["SUPER_ADMIN"]);
  const plans = await db.plan.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" } });
  return (
    <>
      <PageHeader title="New company" subtitle="Provision a customer workspace (e.g. after an enterprise sale). Self-service sign-up uses /register." />
      <Flash searchParams={searchParams} />
      <form action={createTenantAction} className="max-w-3xl space-y-6">
        <Card title="Company">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Company name"><input name="companyName" required className="input" /></Field>
            <Field label="Company code (sign-in)"><input name="slug" required pattern="[a-z0-9][a-z0-9-]{1,30}[a-z0-9]" className="input" /></Field>
            <Field label="RC number"><input name="rcNumber" className="input" /></Field>
            <Field label="TIN"><input name="tin" className="input" /></Field>
            <Field label="Business type"><select name="businessType" className="input">{BUSINESS_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Framework"><select name="reportingFramework" className="input" defaultValue="IFRS_FOR_SMES"><option value="IFRS_FOR_SMES">IFRS for SMEs</option><option value="IFRS">Full IFRS</option></select></Field>
            <Field label="Currency"><select name="baseCurrency" className="input">{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Financial year starts"><select name="fyStartMonth" className="input">{MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></Field>
          </div>
        </Card>
        <Card title="Subscription">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Plan"><select name="planId" className="input">{plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isPublic ? "" : " (private)"}</option>)}</select></Field>
            <Field label="Billing cycle"><select name="billingCycle" className="input"><option value="MONTHLY">Monthly</option><option value="QUARTERLY">Quarterly</option><option value="ANNUAL">Annual</option></select></Field>
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" name="startActive" /> Start as active (paid) instead of a free trial</label>
        </Card>
        <Card title="Company administrator">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name"><input name="adminName" required className="input" /></Field>
            <Field label="Email"><input name="adminEmail" type="email" required className="input" /></Field>
            <Field label="Temporary password" hint="10+ characters, letters and numbers"><input name="password" type="password" required minLength={10} className="input" autoComplete="new-password" /></Field>
          </div>
        </Card>
        <SubmitButton>Create company</SubmitButton>
      </form>
    </>
  );
}
