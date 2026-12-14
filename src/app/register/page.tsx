import { db } from "@/lib/db";
import { Field, Flash, sp, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { AuthFrame } from "@/components/AuthFrame";
import { registerCompany } from "../auth-actions";
import { getPlatformSettings } from "@/lib/settings";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { BUSINESS_TYPES, CURRENCIES, MONTH_NAMES } from "@/lib/reference";

export const metadata = { title: "Register your company" };

export default async function RegisterPage({ searchParams }: { searchParams: SearchParams }) {
  const [p, s, plans] = await Promise.all([
    searchParams,
    getPlatformSettings(),
    db.plan.findMany({ where: { isActive: true, isPublic: true, isCustom: false }, orderBy: { sortOrder: "asc" } }),
  ]);
  if (!s.allowSelfRegistration) {
    return <AuthFrame title="Registration closed"><p className="text-sm text-slate-600">Please contact {s.supportEmail} to open an account.</p></AuthFrame>;
  }
  return (
    <AuthFrame title="Register your company" wide>
      <Flash searchParams={searchParams} />
      <form action={registerCompany} className="space-y-6">
        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">Company</legend>
          <Field label="Company name"><input name="companyName" required className="input" /></Field>
          <Field label="Company code" hint="Used to sign in. Lowercase letters, numbers, hyphens."><input name="slug" required pattern="[a-z0-9][a-z0-9-]{1,30}[a-z0-9]" className="input" /></Field>
          <Field label="CAC registration number (RC)"><input name="rcNumber" className="input" /></Field>
          <Field label="Tax identification number (TIN)"><input name="tin" className="input" /></Field>
          <Field label="Business type">
            <select name="businessType" className="input">{BUSINESS_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </Field>
          <Field label="Reporting framework">
            <select name="reportingFramework" className="input" defaultValue="IFRS_FOR_SMES">
              <option value="IFRS_FOR_SMES">IFRS for SMEs</option>
              <option value="IFRS">Full IFRS</option>
            </select>
          </Field>
          <Field label="Reporting currency">
            <select name="baseCurrency" className="input" defaultValue={s.defaultCurrency}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
          </Field>
          <Field label="Financial year starts">
            <select name="fyStartMonth" className="input" defaultValue="1">{MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>
          </Field>
        </fieldset>

        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">Subscription</legend>
          <Field label="Plan">
            <select name="planId" className="input" defaultValue={sp(p.plan) || plans[0]?.id}>
              {plans.map((pl) => <option key={pl.id} value={pl.id}>{pl.name} — {formatMoney(toMinor(pl.monthlyPrice), pl.currency)}/month · {pl.trialDays}-day free trial</option>)}
            </select>
          </Field>
          <Field label="Billing cycle after trial">
            <select name="billingCycle" className="input"><option value="MONTHLY">Monthly</option><option value="QUARTERLY">Quarterly</option><option value="ANNUAL">Annual</option></select>
          </Field>
        </fieldset>

        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">Company administrator</legend>
          <Field label="Your name"><input name="adminName" required className="input" autoComplete="name" /></Field>
          <Field label="Email"><input name="adminEmail" type="email" required className="input" autoComplete="email" /></Field>
          <Field label="Password" hint="At least 10 characters with letters and numbers."><input name="password" type="password" required minLength={10} className="input" autoComplete="new-password" /></Field>
          <Field label="Confirm password"><input name="confirm" type="password" required className="input" autoComplete="new-password" /></Field>
        </fieldset>

        <p className="text-xs text-slate-500">
          Your workspace is created with a standard IFRS chart of accounts (including Nigerian VAT, WHT, PAYE and pension accounts),
          the current financial year with 12 open monthly periods, and default user roles. You can change all of these later.
        </p>
        <SubmitButton className="btn-primary w-full">Create company workspace</SubmitButton>
      </form>
    </AuthFrame>
  );
}
