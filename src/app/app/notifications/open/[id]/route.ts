import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getTenantContext } from "@/lib/context";

/** Marks one of the signed-in user's alerts read and opens what it points to. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.redirect(new URL("/login", req.url));
  const { id } = await params;
  const n = await db.notification.findFirst({ where: { id, userId: ctx.user.id, tenantId: ctx.tenant.id } });
  if (!n) return NextResponse.redirect(new URL("/app/notifications", req.url));
  if (!n.readAt) await db.notification.update({ where: { id }, data: { readAt: new Date() } });
  // Only same-site paths are followed
  const to = n.href && n.href.startsWith("/app/") ? n.href : "/app/notifications";
  return NextResponse.redirect(new URL(to, req.url));
}
