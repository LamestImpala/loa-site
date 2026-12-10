import { headers } from "next/headers";
import { SHOP_HOST, SHOP_REQUEST_HEADER, matchesHost } from "@/lib/hosts";

// Whether this request is for the shop rather than LOA. Only the 404 needs
// to ask: every other shop page is reached through the (shop) route group.
// The host settles it on curiouserrecords.com (and shop.localhost in dev);
// elsewhere proxy.ts tags requests for /records paths.
export async function isShopRequest() {
  const h = await headers();
  if (h.get(SHOP_REQUEST_HEADER) === "1") return true;
  const host = (h.get("host") ?? "").split(":")[0];
  return (
    matchesHost(host, SHOP_HOST) ||
    (process.env.NODE_ENV === "development" && host === "shop.localhost")
  );
}
