import Link from "next/link";
import { requireTenant } from "@/lib/context";
import { getPlatformSettings } from "@/lib/settings";
import { logout } from "../auth-actions";
import type { Permission } from "@/lib/permissions";
import type { ModuleKey } from "@/lib/modules";
import { unreadCount } from "@/lib/services/notifications";

const NAV: { section?: string; href: string; label: string; perm?: Permission; module?: ModuleKey }[] = [
  { href: "/app", label: "Dashboard" },
  { href: "/app/approvals", label: "Approvals inbox" },
  { section: "Central accounting engine", href: "/app/journals", label: "Journal entries" },
  { href: "/app/accounts", label: "Chart of accounts" },
  { href: "/app/ledger", label: "General ledger", perm: "reports.view" },
  { href: "/app/periods", label: "Periods & year end" },
  { section: "Financial modules", href: "/app/revenue", label: "Revenue & receivables", module: "receivables" },
  { href: "/app/expenditure", label: "Expenditure & payables", module: "payables" },
  { href: "/app/budgets", label: "Budgets", module: "budgets" },
  { href: "/app/treasury", label: "Treasury & cash", module: "banking" },
  { href: "/app/treasury/registers", label: "Investments & borrowings", perm: "treasury.manage", module: "banking" },
  { href: "/app/payroll", label: "Payroll", perm: "payroll.manage", module: "payroll" },
  { href: "/app/tax", label: "Tax schedules & remittances", perm: "tax.manage", module: "tax" },
  { href: "/app/statements", label: "Statements of account" },
  { section: "Reporting", href: "/app/reports/trial-balance", label: "Trial balance", perm: "reports.view" },
  { href: "/app/reports/income-statement", label: "Profit or loss", perm: "reports.view" },
  { href: "/app/reports/financial-position", label: "Financial position", perm: "reports.view" },
  { href: "/app/reports/cash-flow", label: "Cash flows", perm: "reports.view" },
  { href: "/app/reports/changes-in-equity", label: "Changes in equity", perm: "reports.view" },
  { href: "/app/reports/departments", label: "Departmental report", perm: "reports.view" },
  { href: "/app/reports/designer", label: "Report designer", perm: "reports.view", module: "report_designer" },
  { href: "/app/consolidation", label: "Group consolidation", perm: "consolidation.manage", module: "consolidation" },
  { section: "Configuration engine", href: "/app/configuration", label: "Policies & account mappings", perm: "policies.manage" },
  { href: "/app/configuration/approvals", label: "Approval chains", perm: "policies.manage" },
  { href: "/app/settings", label: "Organisation", perm: "settings.manage" },
  { href: "/app/users", label: "Users & roles", perm: "users.manage" },
  { href: "/app/integrations", label: "Integrations & API", perm: "integrations.manage", module: "integrations" },
  { href: "/app/import", label: "Data import", perm: "data.import", module: "import" },
  { href: "/app/modules", label: "Modules & readiness" },
  { href: "/app/subscription", label: "Subscription", perm: "billing.manage" },
  { href: "/app/audit", label: "Audit trail", perm: "audit.view" },
];

export default async function TenantLayout({ children }: { children: React.ReactNode }) {
  const [ctx, s] = await Promise.all([requireTenant(), getPlatformSettings()]);
  const unread = await unreadCount(ctx.user.id);
  const bell = (
    <Link href="/app/notifications" className="flex items-center justify-between rounded-md px-2 py-1.5 text-slate-700 hover:bg-slate-100" title="Notifications">
      <span>Notifications</span>
      {unread > 0 && <span className="rounded-full bg-red-600 px-1.5 text-xs font-semibold text-white">{unread > 99 ? "99+" : unread}</span>}
    </Link>
  );
  const { access, tenant } = ctx;
  // A section heading moves to the first visible item, so hiding a module never loses its heading
  let heading: string | undefined;
  const nav = NAV.flatMap((n) => {
    if (n.section) heading = n.section;
    if ((n.perm && !ctx.permissions.has(n.perm)) || (n.module && !ctx.modules.has(n.module))) return [];
    const item = { ...n, section: heading };
    heading = undefined;
    return [item];
  });
  const banner =
    access.level === "READ_ONLY" ? { tone: "bg-red-50 text-red-800 border-red-200", text: `Read-only: ${access.reason}` }
    : access.reason.startsWith("Payment overdue") ? { tone: "bg-amber-50 text-amber-900 border-amber-200", text: access.reason }
    : tenant.subscription?.status === "TRIAL" && access.daysLeft !== null && access.daysLeft <= 7
      ? { tone: "bg-sky-50 text-sky-900 border-sky-200", text: `Free trial: ${Math.max(access.daysLeft, 0)} day(s) left.` }
    : null;

  return (
    <div className="flex min-h-screen">
      <aside className="no-print hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="border-b border-slate-200 px-5 py-4">
          {tenant.logoUrl && ctx.modules.has("white_label")
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={tenant.logoUrl} alt={tenant.name} className="mb-2 max-h-10" />
            : null}
          <div className="truncate font-semibold text-slate-900" title={tenant.name}>{tenant.name}</div>
          <div className="text-xs text-slate-500">{s.platformName} · {tenant.subscription?.plan.name ?? "No plan"}</div>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-3 text-sm">
          {bell}
          {nav.map((n) => (
            <div key={n.href}>
              {n.section && <div className="mb-1 mt-4 px-2 text-xs font-semibold uppercase tracking-wide text-slate-400">{n.section}</div>}
              <Link href={n.href} className="block rounded-md px-2 py-1.5 text-slate-700 hover:bg-slate-100">{n.label}</Link>
            </div>
          ))}
        </nav>
        <div className="border-t border-slate-200 px-5 py-3 text-xs">
          <div className="font-medium text-slate-800">{ctx.user.name}</div>
          <div className="text-slate-500">{ctx.user.roleName}</div>
          <form action={logout}><button className="mt-2 text-brand-600 hover:underline">Sign out</button></form>
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <div className="no-print flex items-center justify-between border-b border-slate-200 bg-white px-4 py-2 md:hidden">
          <span className="font-semibold">{tenant.name}</span>
          <Link href="/app/notifications" className="ml-auto mr-2 text-sm">Alerts{unread > 0 && <span className="ml-1 rounded-full bg-red-600 px-1.5 text-xs font-semibold text-white">{unread}</span>}</Link>
          <details className="relative">
            <summary className="btn-ghost list-none">Menu</summary>
            <div className="absolute right-0 z-10 mt-1 w-56 rounded-md border bg-white p-2 shadow">
              {nav.map((n) => <Link key={n.href} href={n.href} className="block rounded px-2 py-1 text-sm hover:bg-slate-100">{n.label}</Link>)}
            </div>
          </details>
        </div>
        {s.announcement && <div className="no-print border-b border-amber-200 bg-amber-50 px-6 py-2 text-sm text-amber-900">{s.announcement}</div>}
        {banner && (
          <div className={`no-print flex items-center justify-between border-b px-6 py-2 text-sm ${banner.tone}`}>
            <span>{banner.text}</span>
            {ctx.permissions.has("billing.manage") && <Link href="/app/subscription" className="font-medium underline">Manage subscription</Link>}
          </div>
        )}
        <main className="mx-auto max-w-7xl p-6">{children}</main>
      </div>
    </div>
  );
}
