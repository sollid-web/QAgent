import type { Metadata, Viewport } from "next";
import { Inter, Inter_Tight, JetBrains_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { ProofLinks } from "@/components/ProofLinks";
import { ScrollExperience } from "@/components/ScrollExperience";
import { ServiceWorker } from "@/components/ServiceWorker";
import { TableLabels } from "@/components/TableLabels";
import { LiveAgentToasts, Toaster } from "@/components/Toasts";
import { TxSheet } from "@/components/TxSheet";
import { Providers } from "./providers";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const interTight = Inter_Tight({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--font-inter-tight", display: "swap" });
const jetbrains = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-jetbrains", display: "swap" });

export const metadata: Metadata = {
  title: { default: "QAgent", template: "%s · QAgent" },
  description: "An AI payments agent with on-chain rules, and offline vouchers merchants can trust. tUSD8 on QDay Aevum testnet.",
  applicationName: "QAgent",
  icons: { icon: "/icon.svg" },
  appleWebApp: { capable: true, title: "QAgent", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#060913",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${interTight.variable} ${jetbrains.variable}`}>
      <body>
        <ScrollExperience>
          <Providers>
            <Header />
            {children}
            <ProofLinks />
            <ServiceWorker />
            <TableLabels />
            <Toaster />
            <LiveAgentToasts />
            <TxSheet />
          </Providers>
        </ScrollExperience>
      </body>
    </html>
  );
}
