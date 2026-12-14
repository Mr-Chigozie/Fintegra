import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { apiAuth } from "../_shared";

export async function GET(req: NextRequest) {
  const a = await apiAuth(req, false);
  if (a.error) return a.error;
  const [accounts, departments] = await Promise.all([
    db.account.findMany({ where: { tenantId: a.key.tenantId, isActive: true, isPostable: true }, select: { code: true, name: true, type: true }, orderBy: { code: "asc" } }),
    db.department.findMany({ where: { tenantId: a.key.tenantId, active: true }, select: { code: true, name: true }, orderBy: { code: "asc" } }),
  ]);
  return NextResponse.json({ accounts, departments });
}
