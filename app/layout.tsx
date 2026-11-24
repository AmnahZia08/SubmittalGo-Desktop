import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Submittal Workspace",
  description: "Build polished construction submittals in minutes.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col text-[15px] leading-relaxed text-[var(--sg-ink)]">
        {children}
      </body>
    </html>
  );
}
