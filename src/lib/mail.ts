/**
 * Outgoing email (payslips, statements of account). Configure with
 * SMTP_URL (e.g. smtps://user:pass@smtp.example.com:465) and MAIL_FROM.
 * Every attempt is logged in EmailLog.
 */
import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { db } from "./db";
import { UserError } from "./errors";

export const mailConfigured = () => Boolean(process.env.SMTP_URL && process.env.MAIL_FROM);

let transport: Transporter | null = null;

export async function sendMail(input: {
  tenantId: string; userId?: string; to: string; subject: string; text: string; replyTo?: string | null;
  attachments?: { filename: string; content: Uint8Array | Buffer; contentType?: string }[];
  entityType?: string; entityId?: string;
}): Promise<void> {
  if (!mailConfigured()) throw new UserError("Email is not configured on this server. Set SMTP_URL and MAIL_FROM, or download the PDF instead.");
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(input.to)) throw new UserError(`"${input.to}" is not a valid email address.`);
  transport ??= nodemailer.createTransport(process.env.SMTP_URL);
  try {
    await transport.sendMail({
      from: process.env.MAIL_FROM, to: input.to, subject: input.subject, text: input.text, replyTo: input.replyTo || undefined,
      attachments: input.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.contentType })),
    });
    await db.emailLog.create({ data: { tenantId: input.tenantId, userId: input.userId, to: input.to, subject: input.subject, status: "SENT", entityType: input.entityType, entityId: input.entityId } });
  } catch (e) {
    await db.emailLog.create({ data: { tenantId: input.tenantId, userId: input.userId, to: input.to, subject: input.subject, status: "FAILED", error: String((e as Error).message).slice(0, 500), entityType: input.entityType, entityId: input.entityId } });
    throw new UserError(`Email to ${input.to} failed: ${(e as Error).message}`);
  }
}
