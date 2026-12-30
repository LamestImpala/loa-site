import type { Metadata, Viewport } from "next";
import { ShopFrame } from "./shop-frame";

// The ?v= number is bumped whenever the picture changes, so apps that keep
// link previews by image address fetch the new one.
const SHARE_CARD = {
  url: "/images/brand/share-card.jpg?v=2",
  width: 1200,
  height: 630,
  alt: "Curiouser Records: the engraved White Rabbit emblem over a celestial engraving: used vinyl from Phoenix, AZ",
};

export const metadata: Metadata = {
  metadataBase: new URL("https://curiouserrecords.com"),
  title: "Curiouser Records | Used Vinyl from Phoenix, AZ",
  description:
    "Curiouser and curiouser vinyl finds: used records graded to the Goldmine standard and shipped in proper LP mailers.",
  openGraph: {
    title: "Curiouser Records",
    description:
      "Curiouser and curiouser vinyl finds: used records graded to the Goldmine standard and shipped in proper LP mailers.",
    url: "https://curiouserrecords.com",
    siteName: "Curiouser Records",
    locale: "en_US",
    type: "website",
    // 1200×630 card built by scripts/share-card.mjs. Record pages replace it
    // with their own cover (itemMetadata in records/_item/item-page.tsx).
    images: [SHARE_CARD],
  },
  twitter: {
    card: "summary_large_image",
    title: "Curiouser Records",
    description:
      "Curiouser and curiouser vinyl finds: used records graded to the Goldmine standard and shipped in proper LP mailers.",
    images: [SHARE_CARD],
  },
};

// The root layout declares a near-black themeColor for the dark LOA site;
// the shop is parchment, so mobile browser chrome should match it.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f6efdf",
};

export default function ShopLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <ShopFrame>{children}</ShopFrame>;
}
