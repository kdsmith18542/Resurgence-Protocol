import type { Metadata } from "next";
import { Inter, Syne } from "next/font/google";
import "./globals.css";
import Web3Provider from "@/providers/Web3Provider";
import Header from "@/components/Header";
import IpfsPathHandler from "@/components/IpfsPathHandler";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const syne = Syne({ subsets: ["latin"], variable: "--font-syne", weight: ["400", "500", "600", "700", "800"] });

export const metadata: Metadata = {
  title: "Resurgence Protocol",
  description: "Proof-of-Dormancy Staking for Dead ERC-20 Tokens",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={`${inter.variable} ${syne.variable} text-white min-h-screen`} style={{ background: 'rgb(6, 13, 10)' }}>
        <IpfsPathHandler />
        <Web3Provider>
          <Header />
          <main className="max-w-7xl mx-auto px-4 py-6">{children}</main>
        </Web3Provider>
      </body>
    </html>
  );
}
