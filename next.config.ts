import type { NextConfig } from "next";
import { configHeaderRules } from "./lib/security-headers";

const dev = process.env.NODE_ENV === "development";

const nextConfig: NextConfig = {
  // A stray package-lock.json in the home directory otherwise makes Next
  // treat ~ as the workspace root and module resolution breaks.
  turbopack: {
    root: __dirname,
  },
  // Dev-only: the shop is served on shop.localhost (see proxy.ts).
  allowedDevOrigins: ["shop.localhost"],
  // Don't advertise the framework in an X-Powered-By header.
  poweredByHeader: false,
  experimental: {
    // app/global-not-found.tsx: an address that matches no page gets a
    // server-rendered 404 (the shop's own, on the shop's host).
    globalNotFound: true,
  },
  // Security headers (lib/security-headers.ts): the basic set on every
  // response, and the content security policy on everything except /admin
  // and /pickem, where proxy.ts sends one with a per-request nonce instead.
  async headers() {
    return configHeaderRules({ dev });
  },
  images: {
    // AVIF first: about a third smaller than WebP for the covers and the
    // hero engraving, which matters on a slow phone. WebP for the rest.
    formats: ["image/avif", "image/webp"],
    // The optimizer fetches whatever these patterns allow, so each one names
    // an exact host, no port and no query string. A field left out means
    // "anything" (see remotePatterns in the next/image docs).
    remotePatterns: [
      // Discogs covers. Every cover_image in the catalog and in the Discogs
      // collection feed is on i.discogs.com (checked Nov 24, 2026), so the
      // old *.discogs.com wildcard is gone.
      {
        protocol: "https",
        hostname: "i.discogs.com",
        port: "",
        pathname: "/**",
        search: "",
      },
      // Photos of the actual copy, in the public record-photos bucket.
      {
        protocol: "https",
        hostname: "spmbjuurarlpyqcqxyyz.supabase.co",
        port: "",
        pathname: "/storage/v1/object/public/record-photos/**",
        search: "",
      },
    ],
  },
};

export default nextConfig;
