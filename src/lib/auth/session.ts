import "server-only";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import bcrypt from "bcryptjs";

/**
 * Two kinds of session, never interchangeable:
 *   kind "platform" → SaaS owner staff (super admin console only)
 *   kind "tenant"   → a user of one customer company (that company's books only)
 */
export type Session =
  | { kind: "platform"; uid: string }
  | { kind: "tenant"; uid: string; tid: string };

export const SESSION_COOKIE = "accown_session";
const MAX_AGE = 60 * 60 * 12; // 12 hours

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set to at least 32 characters.");
  return new TextEncoder().encode(s);
}

export async function createSession(session: Session) {
  const token = await new SignJWT({ ...session })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE}s`)
    .sign(secret());
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function readSession(): Promise<Session | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });
    if (payload.kind === "platform" && typeof payload.uid === "string") return { kind: "platform", uid: payload.uid };
    if (payload.kind === "tenant" && typeof payload.uid === "string" && typeof payload.tid === "string") {
      return { kind: "tenant", uid: payload.uid, tid: payload.tid };
    }
    return null;
  } catch {
    return null;
  }
}

export async function destroySession() {
  (await cookies()).delete(SESSION_COOKIE);
}

export const hashPassword = (pw: string) => bcrypt.hash(pw, 12);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);

// Equalise timing when the user does not exist
let DUMMY_HASH: string | undefined;
export async function verifyPasswordOrDummy(pw: string, hash: string | undefined) {
  DUMMY_HASH ??= await bcrypt.hash("timing-equaliser", 12);
  const ok = await bcrypt.compare(pw, hash ?? DUMMY_HASH);
  return Boolean(hash) && ok;
}

export function validatePasswordStrength(pw: string): string | null {
  if (pw.length < 10) return "Password must be at least 10 characters.";
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "Password must contain letters and numbers.";
  return null;
}
