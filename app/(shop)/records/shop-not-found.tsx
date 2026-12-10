import Image from "next/image";
import Link from "next/link";
import { itemSpecShort } from "@/lib/items";
import { cleanDiscogsName, recordPath } from "@/lib/record-info";
import { getListedRecords } from "./data";
import { CelestialBand, GardenWall } from "./shop-hero";

export const NOT_FOUND_TITLE = "Not on the shelf | Curiouser Records";
export const NOT_FOUND_DESCRIPTION =
  "That page isn’t on the shelf at Curiouser Records. It may have sold and come down, or the link is mistyped.";

// The shop's 404, shared by the two ways a visitor lands on one:
// app/global-not-found.tsx for an address that matches no page (rendered on
// the server, with a 404 status), and records/not-found.tsx when a record
// page calls notFound() for a record that has come down.
//
// It sits on the ivory sheet itself, not in a card, under the emblem, and
// offers the three newest records so the page leads somewhere.
export async function ShopNotFound() {
  // The same cached query the shop layout makes, so no second round trip.
  const { records } = await getListedRecords();
  const newest = records
    .filter((r) => !r.sold)
    .sort(
      (a, b) =>
        new Date(b.created_at ?? 0).getTime() -
        new Date(a.created_at ?? 0).getTime()
    )
    .slice(0, 3);
  return (
    <>
      <CelestialBand />
      <GardenWall>
        <div className="shop-shell shop-main shop-lost">
          <Image
            src="/images/brand/logo-192.webp"
            alt=""
            width={192}
            height={192}
            sizes="88px"
            className="shop-lost-emblem"
          />
          <h1>That one isn&rsquo;t on the shelf.</h1>
          <p className="shop-lost-lede">
            It may have sold and come down, or the link is mistyped.
          </p>
          <Link className="btn btn-primary" href="/">
            Browse what&rsquo;s here
          </Link>

          {newest.length ? (
            <section className="shop-lost-newest" aria-labelledby="lost-newest">
              <h2 id="lost-newest">Newest on the shelves</h2>
              <ul className="rp-related-grid shop-lost-grid">
                {newest.map((r) => {
                  const cover = r.photo_urls?.[0] || r.cover_image;
                  return (
                    <li key={r.id}>
                      <Link href={recordPath(r)} className="rp-related-card">
                        <span className="rp-related-cover">
                          {cover ? (
                            <Image
                              src={cover}
                              alt=""
                              width={240}
                              height={240}
                              sizes="(min-width: 640px) 180px, 30vw"
                            />
                          ) : null}
                        </span>
                        <span className="shop-lost-artist">
                          {cleanDiscogsName(r.artist)}
                        </span>
                        <span className="rp-related-title">{r.title}</span>
                        <span className="rp-related-meta">
                          <span>${r.price}</span>
                          <span>{itemSpecShort(r)}</span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      </GardenWall>
    </>
  );
}
