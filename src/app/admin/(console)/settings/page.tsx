import { requirePlatformUser } from "@/lib/context";
import { getPlatformSettings } from "@/lib/settings";
import { CURRENCIES } from "@/lib/reference";
import { Card, Field, Flash, PageHeader, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { saveSettingsAction } from "../actions";

export const metadata = { title: "Platform settings" };

export default async function PlatformSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  await requirePlatformUser(["SUPER_ADMIN"]);
  const s = await getPlatformSettings();
  return (
    <>
      <PageHeader title="Platform settings" subtitle="Branding and defaults shown across the product. No code changes required." />
      <Flash searchParams={searchParams} />
      <form action={saveSettingsAction} className="max-w-3xl space-y-6">
        <Card title="Branding">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Product name"><input name="platformName" defaultValue={s.platformName} required className="input" /></Field>
            <Field label="Tagline"><input name="tagline" defaultValue={s.tagline} className="input" /></Field>
            <Field label="Support email"><input name="supportEmail" type="email" defaultValue={s.supportEmail} className="input" /></Field>
            <Field label="Support phone"><input name="supportPhone" defaultValue={s.supportPhone} className="input" /></Field>
          </div>
        </Card>
        <Card title="Commercial defaults">
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Default currency"><select name="defaultCurrency" defaultValue={s.defaultCurrency} className="input">{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Default trial days"><input name="defaultTrialDays" type="number" min={0} defaultValue={s.defaultTrialDays} className="input" /></Field>
            <Field label="Grace period days" hint="Full access after expiry, then read-only"><input name="defaultGraceDays" type="number" min={0} defaultValue={s.defaultGraceDays} className="input" /></Field>
            <Field label="Invoice prefix"><input name="invoicePrefix" defaultValue={s.invoicePrefix} className="input" /></Field>
          </div>
          <Field label="Payment instructions (shown on customer invoices)" className="mt-4">
            <textarea name="paymentInstructions" rows={4} defaultValue={s.paymentInstructions} className="input" placeholder="Bank name, account name, account number…" />
          </Field>
          <label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" name="allowSelfRegistration" defaultChecked={s.allowSelfRegistration} /> Allow companies to self-register for a free trial</label>
        </Card>
        <Card title="Announcement">
          <Field label="Banner shown to all users (leave blank for none)"><input name="announcement" defaultValue={s.announcement} className="input" /></Field>
        </Card>
        <SubmitButton>Save settings</SubmitButton>
      </form>
    </>
  );
}
