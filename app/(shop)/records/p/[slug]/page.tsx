import type { Metadata } from "next";
import { ItemPage, itemMetadata } from "../../_item/item-page";

// A poster's page: /p/<id>-<slug>. Shared page in _item/item-page.tsx.

export const revalidate = 60;

// No pages are built ahead; each is rendered on its first visit and then
// served from Vercel's cache, refreshed in the background at most once a
// minute. Without this the route rendered on every request (about a second
// before the page could show).
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: PageProps<"/records/p/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  return itemMetadata("poster", slug);
}

export default async function PosterPage({ params }: PageProps<"/records/p/[slug]">) {
  const { slug } = await params;
  return <ItemPage kind="poster" slug={slug} />;
}
