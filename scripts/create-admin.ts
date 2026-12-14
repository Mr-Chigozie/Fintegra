/**
 * Create (or promote) a platform super admin.
 *   npx tsx scripts/create-admin.ts <email> "<name>" [password]
 * If no password is given, a random temporary one is generated and printed.
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";

const [email, name = "Platform Administrator", given] = process.argv.slice(2);
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('Usage: npx tsx scripts/create-admin.ts <email> "<name>" [password]');
  process.exit(1);
}
const password = given ?? `${randomBytes(9).toString("base64url")}7a`;
const db = new PrismaClient();
(async () => {
  const lower = email.toLowerCase();
  const passwordHash = await bcrypt.hash(password, 12);
  const existing = await db.platformUser.findUnique({ where: { email: lower } });
  const user = existing
    ? await db.platformUser.update({ where: { id: existing.id }, data: { role: "SUPER_ADMIN", active: true, passwordHash } })
    : await db.platformUser.create({ data: { email: lower, name, role: "SUPER_ADMIN", passwordHash } });
  await db.platformAuditLog.create({ data: { action: existing ? "staff.promote_cli" : "staff.create_cli", targetType: "PlatformUser", targetId: user.id, details: { email: lower, role: "SUPER_ADMIN" } } });
  console.log(`${existing ? "Updated" : "Created"} super admin ${lower}`);
  console.log(`Password: ${password}`);
})().finally(() => db.$disconnect());
