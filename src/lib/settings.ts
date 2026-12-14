import { db } from "./db";

/**
 * Platform-wide configurable placeholders. Defaults apply until the super
 * admin saves a value in Admin → Platform settings.
 */
export const PLATFORM_DEFAULTS = {
  platformName: "Fintegra",
  tagline: "Enterprise finance on one controlled ledger",
  supportEmail: "support@example.com",
  supportPhone: "",
  defaultCurrency: "NGN",
  defaultTrialDays: 14,
  defaultGraceDays: 7,
  invoicePrefix: "SUB",
  paymentInstructions: "Pay by bank transfer and submit the transfer reference from Subscription → Submit payment.",
  announcement: "",
  allowSelfRegistration: true,
};

export type PlatformSettings = typeof PLATFORM_DEFAULTS;

export async function getPlatformSettings(): Promise<PlatformSettings> {
  const rows = await db.platformSetting.findMany();
  const out: Record<string, unknown> = { ...PLATFORM_DEFAULTS };
  for (const r of rows) if (r.key in PLATFORM_DEFAULTS) out[r.key] = r.value;
  return out as PlatformSettings;
}

export async function savePlatformSettings(values: Partial<PlatformSettings>) {
  await db.$transaction(
    Object.entries(values).map(([key, value]) =>
      db.platformSetting.upsert({ where: { key }, create: { key, value: value as never }, update: { value: value as never } }),
    ),
  );
}
