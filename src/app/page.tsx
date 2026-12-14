import Link from "next/link";
import { db } from "@/lib/db";
import { getPlatformSettings } from "@/lib/settings";
import { formatMoney, toMinor } from "@/lib/accounting/money";
import { MODULES } from "@/lib/modules";

export const dynamic = "force-dynamic";

// ─────────────────────────── content ───────────────────────────

const ICONS: Record<string, string> = {
  ledger: "M4 5h16M4 12h16M4 19h10M8 5v14",
  invoice: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h4",
  bill: "M5 4h14v16l-3-2-2 2-2-2-2 2-2-2-3 2zM9 9h6M9 13h6",
  budget: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  bank: "M3 10l9-6 9 6M5 10v8M19 10v8M9 10v8M15 10v8M3 20h18",
  people: "M16 19v-1a4 4 0 0 0-8 0v1M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M20 19v-1a3 3 0 0 0-3-3M4 19v-1a3 3 0 0 1 3-3",
  tax: "M6 18L18 6M8 8.5a1.5 1.5 0 1 0 0-.01M16 16.5a1.5 1.5 0 1 0 0-.01",
  report: "M4 4h16v16H4zM8 16v-4M12 16V8M16 16v-6",
  group: "M4 7h6v6H4zM14 4h6v6h-6zM14 14h6v6h-6zM10 10h4M17 10v4",
  plug: "M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5",
  shield: "M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6zM9 12l2 2 4-4",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
};

function Icon({ name, className = "h-5 w-5" }: { name: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d={ICONS[name]} />
    </svg>
  );
}

const FEATURE_GROUPS: { icon: string; title: string; text: string; points: string[] }[] = [
  {
    icon: "ledger", title: "Central accounting engine",
    text: "Every module posts through one validated double-entry ledger.",
    points: ["Chart of accounts with IFRS classifications", "Journals, maker-checker approval, reversals", "Financial years, period locking, year-end close", "Immutable posted entries enforced in the database"],
  },
  {
    icon: "invoice", title: "Revenue & receivables",
    text: "From invoice to cash, with clear visibility of what is owed.",
    points: ["Invoices with VAT, receipts and allocation", "Ageing and overdue monitoring", "Statements of account by email or PDF", "Invoices submitted by billing systems via API"],
  },
  {
    icon: "bill", title: "Expenditure & payables",
    text: "Controlled spending with approvals and budget checks built in.",
    points: ["Supplier bills by account and department", "Payment requests through the approval matrix", "Withholding tax on payments", "Cancellation by reversal, never by deletion"],
  },
  {
    icon: "budget", title: "Budgets & control",
    text: "Plan, approve and enforce budgets as spending happens.",
    points: ["Budgets by account and department, with revisions", "Warn or block when a bill exceeds the budget", "Commitments from bills awaiting approval", "Phased budget versus actual"],
  },
  {
    icon: "bank", title: "Treasury & cash",
    text: "Know your cash today and over the next quarter.",
    points: ["Cash position and 13-week forecast", "Bank reconciliation with auto-matching", "Investment and borrowing registers, interest accrual", "Foreign currency rates and revaluation"],
  },
  {
    icon: "people", title: "Payroll",
    text: "Statutory payroll posted straight to the ledger.",
    points: ["PAYE, pension and NHF with editable policy", "Pay groups, allowances, loans and deductions", "Arrears and bonuses taxed correctly", "PDF payslips, downloaded or emailed"],
  },
  {
    icon: "tax", title: "Tax management",
    text: "Return schedules that agree with your ledger.",
    points: ["VAT return: output less input", "WHT, PAYE, pension and NHF schedules", "Each schedule reconciled to its control account", "Remittances posted through approvals"],
  },
  {
    icon: "report", title: "Reporting & report designer",
    text: "Standard statements, plus layouts you design yourself.",
    points: ["Profit or loss, financial position, cash flow, equity", "Design statement and table layouts without code", "Actual, prior year, budget and variance columns", "Excel, PDF and CSV export"],
  },
  {
    icon: "group", title: "Group consolidation",
    text: "Consolidated statements across your group companies.",
    points: ["Subsidiaries join by invitation and consent", "Currency translation with reserve", "Intercompany elimination", "Non-controlling interests and top-side entries"],
  },
  {
    icon: "plug", title: "Integration API & webhooks",
    text: "Connect billing, procurement, HR and project systems.",
    points: ["Post events, journals and documents by API", "Transaction rules map events to entries", "Bank feed endpoint with auto-reconciliation", "Signed webhooks for outbound events"],
  },
];

const CONTROLS = [
  { icon: "shield", title: "Segregation of duties", text: "Preparers cannot approve their own work. Multi-level approval by amount and role." },
  { icon: "bell", title: "Approval alerts", text: "Approvers are notified in-app and by email the moment something needs them." },
  { icon: "ledger", title: "Complete audit trail", text: "Every posting, approval and setting change is recorded in an append-only log." },
  { icon: "group", title: "Isolated workspaces", text: "Each company's books are separate, with granular roles and permissions." },
];

// ─────────────────────────── page ───────────────────────────

export default async function Home() {
  const [s, plans] = await Promise.all([
    getPlatformSettings(),
    db.plan.findMany({ where: { isActive: true, isPublic: true }, orderBy: { sortOrder: "asc" } }),
  ]);
  const moduleName = (k: string) => MODULES.find((m) => m.key === k)?.name ?? k;
  const featured = plans.length > 2 ? plans[plans.length - 2]?.id : undefined;
  const signup = s.allowSelfRegistration ? "/register" : "/login";

  return (
    <div className="min-h-screen bg-white">
      {/* ── Navigation ── */}
      <header className="sticky top-0 z-30 border-b border-emerald-100 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2 text-slate-900">
            <span className="grid h-8 w-8 place-items-center rounded-md bg-brand-600 text-white"><Icon name="ledger" className="h-4 w-4" /></span>
            <span className="text-sm font-semibold sm:text-base">{s.platformName}</span>
          </Link>
          <nav className="flex items-center gap-1 sm:gap-2">
            <a href="#features" className="hidden rounded-md px-3 py-2 text-sm text-slate-600 hover:text-brand-700 md:inline">Features</a>
            <a href="#plans" className="hidden rounded-md px-3 py-2 text-sm text-slate-600 hover:text-brand-700 md:inline">Plans</a>
            <Link href="/login" className="rounded-md px-3 py-2 text-sm font-medium text-brand-700 hover:bg-brand-50">Sign in</Link>
            {s.allowSelfRegistration && <Link href="/register" className="rounded-md bg-brand-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700">Start free trial</Link>}
          </nav>
        </div>
      </header>
      {s.announcement && <div className="bg-amber-50 px-6 py-2 text-center text-sm text-amber-900">{s.announcement}</div>}

      {/* ── Hero ── */}
      <section className="relative overflow-hidden bg-gradient-to-b from-emerald-50 via-white to-white">
        <div className="pointer-events-none absolute -left-40 -top-40 h-[32rem] w-[32rem] rounded-full bg-emerald-200/60 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-48 right-0 h-[28rem] w-[28rem] rounded-full bg-teal-200/40 blur-3xl" />
        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-4 pb-20 pt-16 sm:px-6 lg:grid-cols-2 lg:pt-24">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-white px-3 py-1 text-xs font-medium text-brand-700 shadow-sm">
              <span className="h-1.5 w-1.5 rounded-full bg-brand-600" /> Enterprise financial management, IFRS-ready
            </span>
            <h1 className="mt-5 text-4xl font-semibold leading-tight tracking-tight text-slate-900 sm:text-5xl">
              Run your entire finance function on <span className="bg-gradient-to-r from-brand-600 to-teal-500 bg-clip-text text-transparent">one controlled ledger</span>.
            </h1>
            <p className="mt-5 max-w-xl text-lg text-slate-600">{s.tagline}. Revenue, expenditure, budgets, treasury, payroll, tax and group reporting, all posting through a single double-entry engine with approvals and a full audit trail.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href={signup} className="rounded-md bg-brand-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-emerald-600/25 hover:bg-brand-700">{s.allowSelfRegistration ? "Start your free trial" : "Sign in"}</Link>
              <a href="#features" className="rounded-md border border-brand-600/30 bg-white px-5 py-3 text-sm font-semibold text-brand-700 hover:bg-brand-50">Explore features</a>
            </div>
            <dl className="mt-10 grid max-w-lg grid-cols-3 gap-6 border-t border-emerald-100 pt-6">
              {[["10", "integrated modules"], ["3", "export formats"], ["100%", "ledger-backed reports"]].map(([v, l]) => (
                <div key={l}><dt className="text-2xl font-semibold text-brand-700">{v}</dt><dd className="mt-1 text-xs text-slate-500">{l}</dd></div>
              ))}
            </dl>
          </div>

          {/* Product preview (illustrative) */}
          <div className="relative" aria-hidden>
            <div className="rounded-xl border border-emerald-100 bg-white p-1.5 shadow-2xl shadow-emerald-900/15 ring-1 ring-emerald-100">
              <div className="flex items-center gap-1.5 border-b border-slate-100 px-3 py-2">
                <span className="h-2.5 w-2.5 rounded-full bg-red-300" /><span className="h-2.5 w-2.5 rounded-full bg-amber-300" /><span className="h-2.5 w-2.5 rounded-full bg-emerald-300" />
                <span className="ml-3 text-[11px] text-slate-400">Dashboard</span>
              </div>
              <div className="grid grid-cols-3 gap-2 p-3">
                {[["Cash position", "₦ 482.6m", "text-slate-900"], ["Receivables", "₦ 127.3m", "text-slate-900"], ["Budget used", "64%", "text-emerald-700"]].map(([l, v, c]) => (
                  <div key={l} className="rounded-lg border border-slate-100 bg-slate-50 p-2.5">
                    <div className="text-[10px] uppercase tracking-wide text-slate-400">{l}</div>
                    <div className={`mt-1 text-sm font-semibold ${c}`}>{v}</div>
                  </div>
                ))}
              </div>
              <div className="px-3">
                <div className="rounded-lg border border-slate-100 p-3">
                  <div className="flex items-center justify-between text-[10px] text-slate-400"><span className="uppercase tracking-wide">13-week cash forecast</span><span>inflow · outflow</span></div>
                  <div className="mt-3 flex h-24 items-end gap-1.5">
                    {[38, 52, 45, 60, 48, 70, 64, 58, 75, 68, 82, 72, 88].map((h, i) => (
                      <div key={i} className="flex flex-1 items-end gap-0.5">
                        <div className="w-1/2 rounded-sm bg-emerald-500" style={{ height: `${h}%` }} />
                        <div className="w-1/2 rounded-sm bg-slate-300" style={{ height: `${Math.max(20, h - 22 + (i % 3) * 8)}%` }} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              <div className="p-3">
                <div className="rounded-lg border border-slate-100">
                  <div className="border-b border-slate-100 px-3 py-1.5 text-[10px] uppercase tracking-wide text-slate-400">Awaiting my approval</div>
                  {[["BILL-000214", "Diesel supply", "₦ 4,515,000"], ["PAY-000087", "Contractor payment", "₦ 12,900,000"], ["Pay run 2026-11", "Payroll", "₦ 38,240,500"]].map(([n, d, a]) => (
                    <div key={n} className="flex items-center justify-between border-b border-slate-50 px-3 py-1.5 text-[11px] last:border-0">
                      <span className="font-medium text-slate-700">{n}</span><span className="text-slate-400">{d}</span><span className="tabular-nums text-slate-700">{a}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="absolute -bottom-5 -left-4 hidden rounded-lg border border-emerald-100 bg-white px-3 py-2 text-xs shadow-xl sm:flex sm:items-center sm:gap-2">
              <span className="grid h-6 w-6 place-items-center rounded-full bg-emerald-100 text-emerald-700"><Icon name="bell" className="h-3.5 w-3.5" /></span>
              <span className="text-slate-700">Approval needed: <b>BILL-000214</b></span>
            </div>
          </div>
        </div>
      </section>

      {/* ── Module strip ── */}
      <section className="border-y border-emerald-100 bg-brand-50">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-6 gap-y-2 px-4 py-5 text-sm font-medium text-brand-700 sm:px-6">
          {["General ledger", "Receivables", "Payables", "Budgets", "Treasury", "Payroll", "Tax", "Report designer", "Consolidation", "API"].map((m) => (
            <span key={m} className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-brand-600" />{m}</span>
          ))}
        </div>
      </section>

      {/* ── Features ── */}
      <section id="features" className="scroll-mt-16 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-2xl text-center">
            <p className="text-sm font-semibold uppercase tracking-wide text-brand-600">Everything finance needs</p>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">One platform, every financial process</h2>
            <p className="mt-4 text-slate-600">Each module is switched on as you need it, and every one of them posts through the same validated ledger, so your reports always agree.</p>
          </div>
          <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURE_GROUPS.map((f) => (
              <div key={f.title} className="group rounded-xl border border-slate-200 bg-white p-6 transition hover:-translate-y-0.5 hover:border-brand-600/30 hover:shadow-lg">
                <div className="grid h-10 w-10 place-items-center rounded-lg bg-brand-50 text-brand-700 transition group-hover:bg-brand-600 group-hover:text-white"><Icon name={f.icon} /></div>
                <h3 className="mt-4 text-lg font-semibold">{f.title}</h3>
                <p className="mt-1 text-sm text-slate-600">{f.text}</p>
                <ul className="mt-4 space-y-2 text-sm text-slate-700">
                  {f.points.map((p) => (
                    <li key={p} className="flex gap-2">
                      <svg viewBox="0 0 20 20" className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" fill="currentColor" aria-hidden><path fillRule="evenodd" d="M16.7 5.3a1 1 0 0 1 0 1.4l-8 8a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.4L8 12.6l7.3-7.3a1 1 0 0 1 1.4 0z" clipRule="evenodd" /></svg>
                      <span>{p}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <div className="flex flex-col justify-between rounded-xl bg-gradient-to-br from-brand-600 to-teal-600 p-6 text-white shadow-lg shadow-emerald-600/20">
              <div>
                <h3 className="text-lg font-semibold text-white">Configured, not customised</h3>
                <p className="mt-2 text-sm text-emerald-50/80">Approval matrix, account mappings, tax and payroll policy, report layouts and branding are company settings. No code changes needed.</p>
              </div>
              <Link href={signup} className="mt-6 inline-flex w-fit rounded-md bg-white px-4 py-2 text-sm font-semibold text-brand-700 hover:bg-emerald-50">Get started →</Link>
            </div>
          </div>
        </div>
      </section>

      {/* ── How it works ── */}
      <section className="bg-gradient-to-b from-white to-emerald-50/60">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <h2 className="text-center text-3xl font-semibold tracking-tight">Live in three steps</h2>
          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {[
              ["1", "Create your workspace", "Register your company. A chart of accounts, financial year and roles are set up for you."],
              ["2", "Configure your controls", "Set approval levels, account mappings, tax and payroll policy, and import opening balances."],
              ["3", "Run and report", "Invoice, pay, run payroll and close periods, with statements produced straight from the ledger."],
            ].map(([n, t, d]) => (
              <div key={n} className="relative rounded-xl border border-emerald-100 bg-white p-6 shadow-sm">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-brand-600 text-sm font-semibold text-white">{n}</span>
                <h3 className="mt-4 font-semibold">{t}</h3>
                <p className="mt-1 text-sm text-slate-600">{d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Controls ── */}
      <section className="border-y border-emerald-100 bg-brand-50">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-20 sm:px-6 lg:grid-cols-3">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wide text-brand-600">Built for control</p>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Audit-ready from the first entry</h2>
            <p className="mt-4 text-slate-600">Ledger rules are enforced twice, in the application and again in the database, so balanced books and closed periods cannot be bypassed.</p>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 lg:col-span-2">
            {CONTROLS.map((c) => (
              <div key={c.title} className="rounded-xl border border-emerald-100 bg-white p-5 shadow-sm">
                <div className="grid h-9 w-9 place-items-center rounded-lg bg-brand-600 text-white"><Icon name={c.icon} /></div>
                <h3 className="mt-3 font-semibold text-slate-900">{c.title}</h3>
                <p className="mt-1 text-sm text-slate-600">{c.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Plans ── */}
      {plans.length > 0 && (
        <section id="plans" className="scroll-mt-16 bg-white">
          <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
            <div className="mx-auto max-w-2xl text-center">
              <p className="text-sm font-semibold uppercase tracking-wide text-brand-600">Pricing</p>
              <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Plans that grow with you</h2>
              <p className="mt-4 text-slate-600">Start with the core ledger and add modules as your finance function grows.</p>
            </div>
            <div className="mt-12 grid gap-5 md:grid-cols-2 lg:grid-cols-4">
              {plans.map((p) => {
                const hot = p.id === featured;
                return (
                  <div key={p.id} className={`relative flex flex-col rounded-xl border p-6 ${hot ? "border-brand-600 shadow-xl ring-1 ring-brand-600" : "border-slate-200"}`}>
                    {hot && <span className="absolute -top-3 left-6 rounded-full bg-brand-600 px-3 py-0.5 text-xs font-semibold text-white">Most popular</span>}
                    <h3 className="text-lg font-semibold">{p.name}</h3>
                    <p className="mt-1 min-h-10 text-sm text-slate-600">{p.description}</p>
                    <div className="mt-5 text-3xl font-semibold tracking-tight">
                      {p.isCustom ? "Custom" : <>{formatMoney(toMinor(p.monthlyPrice), p.currency).replace(/\.00$/, "")}<span className="text-sm font-normal text-slate-500"> / month</span></>}
                    </div>
                    <ul className="mt-5 flex-1 space-y-2 text-sm text-slate-700">
                      <li className="flex gap-2"><span className="text-brand-600">✓</span>{p.maxUsers ? `Up to ${p.maxUsers} users` : "Unlimited users"}</li>
                      {p.modules.filter((m) => !["core", "statements", "periods"].includes(m)).map((m) => <li key={m} className="flex gap-2"><span className="text-brand-600">✓</span>{moduleName(m)}</li>)}
                    </ul>
                    {p.isCustom ? (
                      <a href={`mailto:${s.supportEmail}`} className="btn-secondary mt-6">Contact sales</a>
                    ) : s.allowSelfRegistration ? (
                      <Link href={`/register?plan=${p.id}`} className={`${hot ? "btn-primary" : "btn-secondary"} mt-6`}>Start {p.trialDays}-day trial</Link>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* ── Closing CTA ── */}
      <section className="bg-white">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <div className="flex flex-col items-start justify-between gap-6 rounded-2xl bg-gradient-to-r from-brand-600 to-teal-600 px-8 py-10 shadow-xl shadow-emerald-600/20 text-white md:flex-row md:items-center">
            <div>
              <h2 className="text-2xl font-semibold text-white">Ready to bring your finance function together?</h2>
              <p className="mt-2 text-emerald-50/80">Set up your company workspace in minutes. Questions? Write to {s.supportEmail}.</p>
            </div>
            <div className="flex gap-3">
              <Link href={signup} className="rounded-md bg-white px-5 py-3 text-sm font-semibold text-brand-700 hover:bg-emerald-50">{s.allowSelfRegistration ? "Start free trial" : "Sign in"}</Link>
              <a href={`mailto:${s.supportEmail}`} className="rounded-md border border-white/30 px-5 py-3 text-sm font-semibold text-white hover:bg-white/10">Talk to us</a>
            </div>
          </div>
        </div>
      </section>

      {/* ── Footer ── */}
      <footer className="border-t border-emerald-100 bg-brand-50/50">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <span>© {new Date().getFullYear()} {s.platformName}</span>
          <div className="flex flex-wrap gap-4">
            <a href={`mailto:${s.supportEmail}`} className="hover:text-slate-800">{s.supportEmail}</a>
            <Link href="/login" className="hover:text-slate-800">Sign in</Link>
            <Link href="/admin/login" className="hover:text-slate-800">Platform administration</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
