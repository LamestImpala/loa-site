"use client";

import { usePathname } from "next/navigation";
import { SHOP_PATH_PREFIX } from "@/lib/hosts";

// The first Tab stop on every shop page. The list pages (records, posters,
// equipment) skip past the hero straight to the listings; every other page
// (a record, reviews, returns, a 404) has no listings, so it skips to its
// main content instead.
const LIST_PAGE = /^\/(posters|equipment)?\/?$/;

export default function SkipLink() {
  const pathname = usePathname() ?? "/";
  // On localhost the shop is served under /records; on the real host at /.
  const path = pathname.startsWith(SHOP_PATH_PREFIX)
    ? pathname.slice(SHOP_PATH_PREFIX.length) || "/"
    : pathname;
  return LIST_PAGE.test(path) ? (
    <a className="shop-skip-link" href="#records">
      Skip to the listings
    </a>
  ) : (
    <a className="shop-skip-link" href="#main">
      Skip to content
    </a>
  );
}
