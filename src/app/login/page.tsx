import Link from "next/link";
import { Flash, sp, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { tenantLogin } from "../auth-actions";
import { getPlatformSettings } from "@/lib/settings";
import { AuthFrame } from "@/components/AuthFrame";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const [p, s] = await Promise.all([searchParams, getPlatformSettings()]);
  return (
    <AuthFrame title={`Sign in to ${s.platformName}`}>
      <Flash searchParams={searchParams} />
      <form action={tenantLogin} className="space-y-4">
        <label className="block"><span className="label">Company code</span>
          <input name="company" required defaultValue={sp(p.company)} className="input" autoComplete="organization" placeholder="e.g. acme" />
        </label>
        <label className="block"><span className="label">Email</span>
          <input name="email" type="email" required className="input" autoComplete="username" />
        </label>
        <label className="block"><span className="label">Password</span>
          <input name="password" type="password" required className="input" autoComplete="current-password" />
        </label>
        <SubmitButton className="btn-primary w-full">Sign in</SubmitButton>
      </form>
      {s.allowSelfRegistration && (
        <p className="mt-6 text-center text-sm text-slate-500">New company? <Link href="/register" className="link">Start a free trial</Link></p>
      )}
    </AuthFrame>
  );
}
