import type { Metadata } from "next";
import "./globals.css";
import { getPlatformSettings } from "@/lib/settings";

export async function generateMetadata(): Promise<Metadata> {
  const s = await getPlatformSettings();
  return { title: { default: s.platformName, template: `%s · ${s.platformName}` }, description: s.tagline };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB">
      <body>{children}</body>
    </html>
  );
}
