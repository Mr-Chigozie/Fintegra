import type { Prisma } from "@prisma/client";
import { db, type Tx } from "./db";

export async function auditTenant(
  entry: { tenantId: string; userId?: string; userName?: string; action: string; entityType?: string; entityId?: string; details?: Prisma.InputJsonValue },
  tx: Tx | typeof db = db,
) {
  // Pick fields explicitly: callers often spread an actor object carrying extra keys
  const { tenantId, userId, userName, action, entityType, entityId, details } = entry;
  await tx.auditLog.create({ data: { tenantId, userId, userName, action, entityType, entityId, details } });
}

export async function auditPlatform(
  entry: { actorId?: string; action: string; targetType?: string; targetId?: string; details?: Prisma.InputJsonValue },
  tx: Tx | typeof db = db,
) {
  await tx.platformAuditLog.create({ data: entry });
}
