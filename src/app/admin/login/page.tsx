import { Flash, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { AuthFrame } from "@/components/AuthFrame";
import { platformLogin } from "../../auth-actions";

export const metadata = { title: "Platform administration" };

export default function AdminLogin({ searchParams }: { searchParams: SearchParams }) {
  return (
    <AuthFrame title="Platform administration">
      <Flash searchParams={searchParams} />
      <form action={platformLogin} className="space-y-4">
        <label className="block"><span className="label">Email</span><input name="email" type="email" required className="input" autoComplete="username" /></label>
        <label className="block"><span className="label">Password</span><input name="password" type="password" required className="input" autoComplete="current-password" /></label>
        <SubmitButton className="btn-primary w-full">Sign in</SubmitButton>
      </form>
      <p className="mt-6 text-xs text-slate-500">For the SaaS operator’s staff only. Company users sign in at /login.</p>
    </AuthFrame>
  );
}
