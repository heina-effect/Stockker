import type { Metadata } from "next";
import "./globals.css";
import { ThemeProvider } from "next-themes";
import { LiveMarketProvider } from "@/components/dashboard/live-market-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";

export const metadata: Metadata = {
  title: { default: "Stockker", template: "%s | Stockker" },
  description: "국내 주식 리서치 대시보드",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko" suppressHydrationWarning>
      <body
        className="bg-background text-foreground antialiased font-sans"
      >
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <LiveMarketProvider>
            <TooltipProvider>
              {children}
              <Toaster />
            </TooltipProvider>
          </LiveMarketProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
