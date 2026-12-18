import type { Metadata } from "next";
import { Bricolage_Grotesque, Instrument_Sans } from "next/font/google";
import "./globals.css";

const display = Bricolage_Grotesque({ variable: "--font-bricolage", subsets: ["latin"], weight: ["600", "800"] });
const sans = Instrument_Sans({ variable: "--font-instrument", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Paywaken: Kemi follows up with customers who stopped halfway",
  description:
    "Connect Paystack, Stripe or Bachs with one read-only key. Kemi shows what your last 30 days of unfinished payments were worth, then follows up once, kindly, and never with someone who already paid.",
  openGraph: {
    title: "Paywaken",
    description: "Connect your payments. Kemi follows up with everyone who stopped.",
    siteName: "Paywaken",
    type: "website",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
