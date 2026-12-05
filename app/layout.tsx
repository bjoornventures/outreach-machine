import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// One family for everything, like the Clientb dashboard. The file is in app/fonts (Google Fonts' latin variable woff2): the build used to fetch it from
// Google at build time, and that failed three times on 4 Nov 2026, so the hosted build now needs nothing from outside.
const jakarta = localFont({ src: "./fonts/plus-jakarta-sans-latin.woff2", weight: "200 800", variable: "--f-body", display: "swap" });

export const metadata: Metadata = {
  title: "Bjoorn Hub",
  description: "Bjoorn Ventures: people, clients, delivery.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={jakarta.variable}>
      <body className="antialiased">{children}</body>
    </html>
  );
}
