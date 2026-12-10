import type { Metadata } from "next";
import { ItemPage, itemMetadata } from "../../_item/item-page";

// A record's page: /r/<id>-<slug>. The page itself is shared with posters
// and equipment (see _item/item-page.tsx); this file only names the kind.

export const revalidate = 60;

// No pages are built ahead; each is rendered on its first visit and then
// served from Vercel's cache, refreshed in the background at most once a
// minute. Without this the route rendered on every request (about a second
// before the page could show).
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: PageProps<"/records/r/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  return itemMetadata("record", slug);
}

export default async function RecordPage({ params }: PageProps<"/records/r/[slug]">) {
  const { slug } = await params;
  return <ItemPage kind="record" slug={slug} />;
}
