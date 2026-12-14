import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getTenantContext } from "@/lib/context";
import { auditTenant } from "@/lib/audit";
import { loadPayslips, payslipTable } from "@/lib/services/payroll";
import { reportMeta } from "@/lib/reporting/build";
import { toPdf } from "@/lib/reporting/pdf";

/** Payslip PDF: one employee (?employee=) or the whole run, one page each. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getTenantContext();
  if (!ctx || ctx.access.level === "BLOCKED") return new NextResponse("Unauthorised", { status: 401 });
  if (!ctx.permissions.has("payroll.manage") || !ctx.modules.has("payroll")) return new NextResponse("Forbidden", { status: 403 });
  const run = await db.payRun.findFirst({ where: { id, tenantId: ctx.tenant.id } });
  if (!run) return new NextResponse("Not found", { status: 404 });
  const employee = req.nextUrl.searchParams.get("employee") ?? undefined;
  const slips = await loadPayslips(ctx.tenant.id, id, employee);
  if (!slips.length) return new NextResponse("No payslips", { status: 404 });
  const pdf = await toPdf(slips.map((s) => payslipTable(s, ctx.tenant.baseCurrency)), reportMeta(ctx));
  await auditTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id, userName: ctx.user.name, action: "payslips.download", entityType: "PayRun", entityId: id, details: { employee: employee ?? "all", count: slips.length } });
  const name = employee ? `payslip-${run.period}-${slips[0].employee.staffNo}` : `payslips-${run.period}`;
  return new NextResponse(pdf as BodyInit, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}.pdf"`, "Cache-Control": "no-store" } });
}
