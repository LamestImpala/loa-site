"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import { shopNamespacedUrl } from "@/lib/hosts";
import { notCounted } from "@/lib/no-track";

// Defined at module scope: <Analytics> keys an effect on this prop, so a stable
// reference keeps it from re-registering on every render.
// Null drops the event: the owner's own visits (lib/no-track.ts).
function beforeSend(event: BeforeSendEvent): BeforeSendEvent | null {
  if (notCounted()) return null;
  return { ...event, url: shopNamespacedUrl(event.url) };
}

export default function VercelAnalytics() {
  return <Analytics beforeSend={beforeSend} />;
}
