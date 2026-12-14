/**
 * Money is handled as integer minor units (kobo / cents) in `bigint`.
 * Never use JS floating point for ledger arithmetic.
 */

export type Minor = bigint;

const DECIMAL_RE = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;

/** Parse "1,234.5" / "1234.56" / Prisma Decimal / number into minor units. Throws on invalid input or >2 dp. */
export function toMinor(value: string | number | { toString(): string }): Minor {
  const raw = (typeof value === "number" ? value.toFixed(2) : value.toString()).replace(/,/g, "").trim();
  if (raw === "") return 0n;
  // Prisma Decimal may render e.g. "500000" or "500000.5" or "1e+21" (we never store that large)
  const m = DECIMAL_RE.exec(raw);
  if (!m) throw new Error(`Invalid amount "${value}". Use up to 2 decimal places.`);
  const [, neg, whole, frac = ""] = m;
  const minor = BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0"));
  return neg ? -minor : minor;
}

/** Minor units → plain decimal string suitable for Prisma Decimal ("1234.56"). */
export function toDecimalString(minor: Minor): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

const SYMBOLS: Record<string, string> = { NGN: "₦", USD: "$", GBP: "£", EUR: "€", GHS: "GH₵", KES: "KSh", ZAR: "R" };

/** Accounting presentation: thousands separators, negatives in parentheses. */
export function formatMoney(minor: Minor, currency?: string, opts: { blankZero?: boolean } = {}): string {
  if (opts.blankZero && minor === 0n) return "—";
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (abs % 100n).toString().padStart(2, "0");
  const sym = currency ? (SYMBOLS[currency] ?? `${currency} `) : "";
  const body = `${sym}${whole}.${frac}`;
  return neg ? `(${body})` : body;
}

export function sum(values: Iterable<Minor>): Minor {
  let t = 0n;
  for (const v of values) t += v;
  return t;
}

/** Ratio as a JS number, for display only (never for postings). */
export function ratio(numerator: Minor, denominator: Minor): number | null {
  if (denominator === 0n) return null;
  return Number(numerator * 10000n / denominator) / 10000;
}
