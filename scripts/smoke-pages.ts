import { SignJWT } from "jose";
import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();
const BASE = "http://localhost:3456";
const secret = new TextEncoder().encode(process.env.SESSION_SECRET!);
const tok = (p: Record<string, string>) => new SignJWT(p).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(secret);
async function get(path: string, cookie?: string) {
  const r = await fetch(BASE + path, { headers: cookie ? { cookie: `accown_session=${cookie}` } : {}, redirect: "manual" });
  const body = await r.text();
  return { status: r.status, loc: r.headers.get("location"), body };
}
async function main() {
  for (let i = 0; i < 30; i++) { try { await fetch(BASE); break; } catch { await new Promise((r) => setTimeout(r, 1000)); } }
  const t = await db.tenant.findUniqueOrThrow({ where: { slug: "demo" } });
  const u = await db.user.findFirstOrThrow({ where: { tenantId: t.id } });
  const admin = await db.platformUser.findFirstOrThrow();
  const j = await db.journalEntry.findFirstOrThrow({ where: { tenantId: t.id, status: "POSTED" } });
  const acc = await db.account.findFirstOrThrow({ where: { tenantId: t.id, code: "1020" } });
  const plan = await db.plan.findFirstOrThrow();
  const tc = await tok({ kind: "tenant", uid: u.id, tid: t.id });
  const pc = await tok({ kind: "platform", uid: admin.id });
  const pages: [string, string | undefined, RegExp][] = [
    ["/", undefined, /Plans/], ["/login", undefined, /Company code/], ["/register", undefined, /Create company workspace/], ["/admin/login", undefined, /Platform administration/],
    ["/app", tc, /Dashboard/], ["/app/journals", tc, /JV-0000/], ["/app/journals/new", tc, /New journal entry/], [`/app/journals/${j.id}`, tc, /Prepared by/],
    ["/app/accounts", tc, /Retained Earnings/], [`/app/accounts/${acc.id}`, tc, /Bank/], [`/app/ledger?account=${acc.id}`, tc, /Opening balance/],
    ["/app/periods", tc, /Jan \d{4}/], ["/app/reports/trial-balance", tc, /Totals[\s\S]{0,40}✓/], ["/app/reports/income-statement", tc, /Profit \/ \(loss\) for the period/],
    ["/app/reports/financial-position", tc, /TOTAL EQUITY AND LIABILITIES/], ["/app/reports/cash-flow", tc, /end of period/], ["/app/reports/changes-in-equity", tc, /Total equity/],
    ["/app/reports/export?report=tb", tc, /Code","Account/], ["/app/settings", tc, /Company identity/], ["/app/users", tc, /Roles and permissions/],
    ["/app/subscription", tc, /Current plan/], ["/app/audit", tc, /journal\.post/],
    ["/admin", pc, /MRR/], ["/admin/tenants", pc, /Demo Trading/], [`/admin/tenants/${t.id}`, pc, /Subscription controls/], ["/admin/tenants/new", pc, /Create company/],
    ["/admin/plans", pc, /Professional/], [`/admin/plans/${plan.id}`, pc, /Rates/], ["/admin/plans/new", pc, /New plan/], ["/admin/payments", pc, /Awaiting verification/],
    ["/admin/settings", pc, /Payment instructions/], ["/admin/staff", pc, /Add staff member/], ["/admin/audit", pc, /Platform audit log/],
  ];
  let fail = 0;
  for (const [path, c, re] of pages) {
    const r = await get(path, c);
    const ok = r.status === 200 && re.test(r.body);
    if (!ok) fail++;
    console.log(`${ok ? "OK  " : "FAIL"} ${r.status} ${path}${ok ? "" : `  loc=${r.loc} ` + (r.body.match(/<title>[^<]*/)?.[0] ?? r.body.slice(0, 200))}`);
  }
  // Isolation: tenant session cannot reach admin; platform session cannot reach tenant app; foreign journal is 404
  const iso: [string, string | undefined, (r: Awaited<ReturnType<typeof get>>) => boolean, string][] = [
    ["/admin", tc, (r) => r.status === 307 && /admin\/login/.test(r.loc ?? ""), "tenant user → admin console redirected to login"],
    ["/app", pc, (r) => r.status === 307 && /\/login/.test(r.loc ?? ""), "platform staff → tenant app redirected to login"],
    ["/app", undefined, (r) => r.status === 307, "anonymous → /app redirected"],
    ["/app/journals/does-not-exist", tc, (r) => r.status === 404, "unknown journal → 404"],
    ["/app/reports/export?report=tb", undefined, (r) => r.status === 401, "anonymous export → 401"],
  ];
  for (const [path, c, check, label] of iso) { const r = await get(path, c); const ok = check(r); if (!ok) fail++; console.log(`${ok ? "OK  " : "FAIL"} ${label} (${r.status} ${r.loc ?? ""})`); }
  console.log(fail ? `${fail} FAILED` : "ALL PAGES OK");
  await db.$disconnect();
}
main();
