import { NextResponse, type NextRequest } from "next/server";
import { getTenantContext } from "@/lib/context";
import { auditTenant } from "@/lib/audit";
import { buildReportTable, reportMeta, ReportError } from "@/lib/reporting/build";
import { slug, toCsv } from "@/lib/reporting/table";
import { toXlsx } from "@/lib/reporting/xlsx";
import { toPdf } from "@/lib/reporting/pdf";

const TYPES = {
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
} as const;

/**
 * Export any report as CSV, Excel or PDF:
 *   ?report=tb|is|fp|cf|ce|dept | layout:<id> | soa&party=<id> | tax-vat|tax-wht|tax-paye|tax-pension|tax-nhf | group-tb|group-is|group-fp|group-layout&group=<id>
 *   &format=csv|xlsx|pdf &from= &to= [&dept=]
 * Read-only companies may still export their records.
 */
export async function GET(req: NextRequest) {
  const ctx = await getTenantContext();
  if (!ctx || ctx.access.level === "BLOCKED") return new NextResponse("Unauthorised", { status: 401 });
  if (!ctx.modules.has("export")) return new NextResponse("Report export is not included in your plan.", { status: 403 });
  const params = Object.fromEntries(req.nextUrl.searchParams);
  const format = (params.format ?? "csv") as keyof typeof TYPES;
  if (!(format in TYPES)) return new NextResponse("Unknown format", { status: 400 });

  let built;
  try {
    built = await buildReportTable(ctx, params);
  } catch (e) {
    if (e instanceof ReportError) return new NextResponse(e.message, { status: 403 });
    // Layout and validation errors are shown to the user; database errors are not
    if (e instanceof Error && !e.constructor.name.startsWith("Prisma")) return new NextResponse(e.message, { status: 400 });
    throw e;
  }
  const meta = reportMeta(ctx);
  const body = format === "csv" ? toCsv(built.table, meta) : format === "xlsx" ? toXlsx(built.table, meta) : await toPdf(built.table, meta);
  await auditTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id, userName: ctx.user.name, action: "report.export", details: { report: params.report, format, from: built.range.fromStr, to: built.range.toStr } });
  return new NextResponse(body as BodyInit, {
    headers: {
      "Content-Type": TYPES[format],
      "Content-Disposition": `attachment; filename="${ctx.tenant.slug}-${slug(built.name)}-${built.range.toStr}.${format}"`,
      "Cache-Control": "no-store",
    },
  });
}
