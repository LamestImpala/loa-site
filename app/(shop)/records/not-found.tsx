import { ShopNotFound } from "./shop-not-found";

// A record, poster or item page whose listing has come down calls
// notFound(), which lands here. An address that matches no page at all is
// app/global-not-found.tsx instead; both draw the same page.
export default function NotFound() {
  return <ShopNotFound />;
}
