import { getTenantContext } from "@/lib/context";
import { getPlatformSettings } from "@/lib/settings";
import { logout } from "../auth-actions";
import { AuthFrame } from "@/components/AuthFrame";

export default async function Blocked() {
  const [ctx, s] = await Promise.all([getTenantContext(), getPlatformSettings()]);
  return (
    <AuthFrame title="Access suspended">
      <p className="text-sm text-slate-600">{ctx?.access.reason ?? "This account is not available."}</p>
      <p className="mt-3 text-sm text-slate-600">Your financial records are retained. Contact {s.supportEmail} to restore access or request an export.</p>
      <form action={logout} className="mt-6"><button className="btn-secondary">Sign out</button></form>
    </AuthFrame>
  );
}
