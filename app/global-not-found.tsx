import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import Link from "next/link";
import { SpeedInsights } from "@vercel/speed-insights/next";
import VercelAnalytics from "./analytics";
import "./globals.css";
import { ShopFrame } from "./(shop)/shop-frame";
import {
  NOT_FOUND_DESCRIPTION,
  NOT_FOUND_TITLE,
  ShopNotFound,
} from "./(shop)/records/shop-not-found";
import { isShopRequest } from "./(shop)/shop-request";

// Any address that matches no page, on either site. Next renders this file
// on the server with a 404 status instead of the layouts, so it brings its
// own <html>, styles and analytics (the same as app/layout.tsx).
//
// It replaced a catch-all page under the shop that called notFound(): in
// Next 16 a 404 thrown from a page is drawn in the browser only, so the
// HTML a crawler or a slow phone got had an empty <body> and the home
// page's title. Record pages that call notFound() still go through
// app/(shop)/records/not-found.tsx, which draws the same shop page.

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

export async function generateMetadata(): Promise<Metadata> {
  if (await isShopRequest()) {
    return { title: NOT_FOUND_TITLE, description: NOT_FOUND_DESCRIPTION };
  }
  return { title: "Page not found | Late Onset Audiophile" };
}

export async function generateViewport(): Promise<Viewport> {
  return {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    themeColor: (await isShopRequest()) ? "#f6efdf" : "#0a0a0a",
  };
}

export default async function GlobalNotFound() {
  const shop = await isShopRequest();
  return (
    <html lang="en" className={geistSans.variable}>
      <body className="bg-neutral-950 text-neutral-100 font-sans antialiased">
        {shop ? (
          <ShopFrame>
            <ShopNotFound />
          </ShopFrame>
        ) : (
          <main className="grid min-h-screen place-items-center px-6 text-center">
            <div>
              <h1 className="text-3xl font-semibold">Page not found</h1>
              <p className="mt-3 text-neutral-400">
                There&rsquo;s nothing at this address.
              </p>
              <Link
                className="mt-6 inline-block underline underline-offset-4"
                href="/"
              >
                Back to the home page
              </Link>
            </div>
          </main>
        )}
        <VercelAnalytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
