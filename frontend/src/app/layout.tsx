import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import Web3Provider from "@/providers/Web3Provider";
import AppShell from "@/components/shell/AppShell";
import IpfsPathHandler from "@/components/IpfsPathHandler";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";

// Vendored latin-subset variable fonts. Keeping them local makes the static export
// deterministic: next/font/google fetches CSS and font files at build time, which fails
// CI whenever the font CDN is blocked or returns an unexpected response.
const inter = localFont({
  src: "./fonts/inter-latin.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
});
const space = localFont({
  src: "./fonts/space-grotesk-latin.woff2",
  variable: "--font-space",
  weight: "300 700",
  display: "swap",
});
const mono = localFont({
  src: "./fonts/jetbrains-mono-latin.woff2",
  variable: "--font-jetbrains",
  weight: "400 800",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Resurgence Protocol",
  description: "Stake tokens from failed crypto projects, sell them at the exit desk, and claim rewards for coins left untouched.",
  icons: { icon: "/brand/mark.png" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F6F7F9" },
    { media: "(prefers-color-scheme: dark)", color: "#0B1220" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The boot script below may change data-theme and data-layout before React hydrates.
    <html lang="en" data-theme="ledger" data-layout="side" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className={`${inter.variable} ${space.variable} ${mono.variable} min-h-screen`}>
        <IpfsPathHandler />
        <Web3Provider>
          <AppShell>{children}</AppShell>
        </Web3Provider>
      </body>
    </html>
  );
}
