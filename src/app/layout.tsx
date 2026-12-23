import type { Metadata } from "next";
import { Inter } from "next/font/google";
import Header from "@/components/common/Header";
import { getActivePublicDomain, getActiveYear } from "@/lib/edition";
import ChatWidget from "@/components/features/ai-chat/ChatWidget";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  fallback: ["system-ui", "arial"],
  preload: true,
});

const activeYear = getActiveYear();
const activeDomain = getActivePublicDomain();

export const metadata: Metadata = {
  title: `Shackles ${activeYear} | Shackles Symposium`,
  description: `Official registration portal for Shackles Symposium ${activeYear} on ${activeDomain}.`,
  manifest: `/manifest.webmanifest?v=${encodeURIComponent(String(activeYear))}`,
};

export const viewport = {
  themeColor: "#111827",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning className={`${inter.className} min-h-screen flex flex-col bg-gray-50 text-gray-900 antialiased`}>
        <Header />
        <main className="flex-1 w-full max-w-7xl mx-auto px-4 py-8">
          {children}
        </main>
        <ChatWidget />
      </body>
    </html>
  );
}
