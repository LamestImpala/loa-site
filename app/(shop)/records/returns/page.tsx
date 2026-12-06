import type { Metadata } from "next";
import Link from "next/link";
import {
  REFUND_BUSINESS_DAYS,
  RETURN_WINDOW_DAYS,
  SELLER_INFO,
} from "@/lib/records";
import { CelestialBand, GardenWall } from "../shop-hero";

// The return policy in full. The buying terms and the footer promise to
// "make it right" in a line; this page says what that means: what comes
// back, by when, how, who pays, and when the money returns. Google Merchant
// Center needs those facts on a page of their own, and its return settings
// must match this page, so change the two together.

export const metadata: Metadata = {
  title: "Returns | Curiouser Records",
  description: `Return policy for Curiouser Records: anything that arrives damaged or not as described can come back within ${RETURN_WINDOW_DAYS} days, at no cost to you, for a full refund.`,
  alternates: { canonical: "/returns" },
};

export default function ReturnsPage() {
  const email = SELLER_INFO.contactEmail;
  return (
    <>
      <CelestialBand />
      <GardenWall>
        <header className="shop-shell shop-reviews-head shop-policy-col">
          <Link className="shop-reviews-back" href="/">
            ← Back to the records
          </Link>
          <h1>Returns</h1>
        </header>

        <section
          className="shop-shell shop-policy shop-policy-col"
          aria-label="Return policy"
        >
          <p className="shop-terms-lede">
            I grade everything myself and describe it as I find it. If
            something reaches you damaged, or it isn&rsquo;t what the listing
            said, send it back and I&rsquo;ll refund you in full.
          </p>
          <div className="shop-terms-list">
            <div>
              <strong>What can come back:</strong> Anything that arrives
              damaged, or that doesn&rsquo;t match the grade or description in
              its listing. A skip or surface noise the grade didn&rsquo;t lead
              you to expect counts.
            </div>
            <div>
              <strong>When:</strong> Email me within {RETURN_WINDOW_DAYS} days
              of delivery.
            </div>
            <div>
              <strong>How:</strong> Write to{" "}
              <a href={`mailto:${email}?subject=Return`}>{email}</a> with the
              name on the order and a photo of the problem (or a note on what
              you hear, if the fault is in the sound). I&rsquo;ll reply with a
              prepaid label to send it back by mail.
            </div>
            <div>
              <strong>What it costs you:</strong> Nothing. I pay the return
              shipping, and there is no restocking fee.
            </div>
            <div>
              <strong>Your refund:</strong> Everything you paid, shipping
              included, goes back through PayPal within {REFUND_BUSINESS_DAYS}{" "}
              business days of the return reaching me.
            </div>
            <div>
              <strong>Rather keep it?</strong> Tell me, and we can settle on a
              partial refund instead.
            </div>
            <div>
              <strong>Exchanges:</strong> None. Everything here is a single
              copy, so there is nothing to swap it for.
            </div>
            <div>
              <strong>Change of mind:</strong> Each listing shows its grade
              and its flaws up front, so I don&rsquo;t take returns on
              something that arrived as described.
            </div>
          </div>
          <p className="shop-policy-note">
            This policy covers orders shipped within the United States, which
            is everywhere the shop ships.
          </p>
          <p className="shop-policy-end">
            <Link className="btn btn-primary" href="/">
              Browse the records
            </Link>
          </p>
        </section>
      </GardenWall>
    </>
  );
}
