import Link from "next/link";
import { requirePlatformUser } from "@/lib/context";
import { getPlatformSettings } from "@/lib/settings";
import { logout } from "../../auth-actions";

const NAV = [
  ["/admin", "Overview"],
  ["/admin/tenants", "Companies & licences"],
  ["/admin/plans", "Plans & pricing"],
  ["/admin/payments", "Payments"],
  ["/admin/settings", "Platform settings"],
  ["/admin/staff", "Platform staff"],
  ["/admin/audit", "Audit log"],
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const [user, s] = await Promise.all([requirePlatformUser(), getPlatformSettings()]);
  return (
    <div className="min-h-screen">
      <header className="bg-brand-900 text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="font-semibold">{s.platformName} <span className="ml-1 rounded bg-white/10 px-2 py-0.5 text-xs font-normal">Platform administration</span></div>
          <nav className="flex flex-wrap gap-1 text-sm">
            {NAV.map(([href, label]) => <Link key={href} href={href} className="rounded px-2.5 py-1 hover:bg-white/10">{label}</Link>)}
          </nav>
          <div className="flex items-center gap-3 text-xs">
            <span>{user.name} · {user.role.replace("_", " ").toLowerCase()}</span>
            <form action={logout}><button className="underline">Sign out</button></form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl p-6">{children}</main>
    </div>
  );
}
