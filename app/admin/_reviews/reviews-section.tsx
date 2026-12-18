"use client";

import { useMemo, useState } from "react";
import type { ReviewStatus, ShopReview } from "@/lib/supabase";
import {
  buyerFirstName,
  publishedReviewUrl,
  reviewDmText,
  reviewUrl,
  SOURCE_LABELS,
  stars,
} from "@/lib/review";
import {
  askableOrders,
  IMPORT_SOURCES,
  parseImportedReview,
  recordsBySale,
  type AskableOrder,
} from "@/lib/admin/reviews";
import { orderNumbers } from "@/lib/admin/combined";
import {
  addImportedReview,
  ensureReviewInvite,
  updateReview,
  type ReviewPatch,
} from "@/lib/admin/reviews-db";
import { buyerLabel } from "@/lib/admin/buyers";
import { useAdmin } from "../_shell/admin-provider";
import { CombineControl } from "../_shell/combine-control";
import { PageHeader } from "../_shell/primitives";
import { buttonClass, inputClass, smallButtonClass, timeAgo, useCopied } from "../_shell/ui";

// Reviews (/admin/reviews). Buyer reviews arrive pending (from the
// emailed or copied /review link) and go public only when published;
// featured ones are quoted first on the shop home. Reviews from Discogs,
// eBay or Reddit are typed in below and go live at once. "Ask for a
// review" lists recent buyers: email buyers get the link automatically
// ten days after drop-off; anyone's link can be copied into a DM. Orders
// one buyer paid for separately can be combined into one sale there, so
// they share one row, one link and one review.

const STATUS_STYLE: Record<ReviewStatus, string> = {
  pending: "border-amber-400/40 text-amber-300",
  published: "border-emerald-500/40 text-emerald-300",
  hidden: "border-white/15 text-neutral-400",
};

const emptyImport = {
  source: "discogs",
  sourceUrl: "",
  reviewerName: "",
  rating: "5",
  body: "",
  reviewedOn: "",
};

export function ReviewsSection() {
  const {
    supabase,
    reviews,
    setReviews,
    reviewInvites,
    setReviewInvites,
    orders,
    shipments,
    records,
    pushToast,
    copyText,
  } = useAdmin();
  const { isCopied, flash } = useCopied();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [replyOpen, setReplyOpen] = useState<number | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [importForm, setImportForm] = useState(emptyImport);
  const [importOpen, setImportOpen] = useState(false);
  const [importing, setImporting] = useState(false);

  const pending = reviews.filter((r) => r.status === "pending");
  const shown = reviews.filter((r) => r.status !== "pending" && (showHidden || r.status !== "hidden"));
  const hiddenCount = reviews.filter((r) => r.status === "hidden").length;
  const published = reviews.filter((r) => r.status === "published");
  const rated = published.filter((r) => r.rating != null);
  const average = rated.length
    ? rated.reduce((n, r) => n + (r.rating ?? 0), 0) / rated.length
    : null;

  const askable = useMemo(
    () => askableOrders(orders, shipments, reviewInvites, reviews),
    [orders, shipments, reviewInvites, reviews]
  );
  // Keyed by order; a combined sale's orders each list the whole sale.
  const bought = useMemo(() => recordsBySale(records, orders), [records, orders]);

  // What the buyer bought, one "Artist — Title" per line.
  function boughtList(orderId: number | null) {
    const list = orderId == null ? [] : bought.get(orderId) ?? [];
    if (list.length === 0) return null;
    return (
      <ul className="mt-1 basis-full text-xs text-neutral-400">
        {list.map((r) => (
          <li key={r.id}>
            {r.artist} — {r.title}
          </li>
        ))}
      </ul>
    );
  }

  async function save(r: ShopReview, patch: ReviewPatch, done?: string) {
    setBusyId(r.id);
    try {
      const saved = await updateReview(supabase, r.id, patch);
      setReviews((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
      if (done) pushToast("success", done);
      return true;
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Couldn't save the review");
      return false;
    } finally {
      setBusyId(null);
    }
  }

  // Copies the ready-to-paste DM (name, records, link), or just the link.
  // The link is made on first copy, which is what marks the buyer asked.
  // A combined sale has one link: the one an order of it already holds,
  // else a new one on its first order.
  async function copyAsk(a: AskableOrder, what: "dm" | "link") {
    const order = a.order;
    try {
      const invite = await ensureReviewInvite(supabase, a.invite?.order_id ?? order.id);
      setReviewInvites((prev) =>
        prev.some((i) => i.id === invite.id) ? prev : [invite, ...prev]
      );
      const url = reviewUrl(invite.token);
      const text =
        what === "dm"
          ? reviewDmText({
              firstName: a.members.map(buyerFirstName).find(Boolean) ?? null,
              records: bought.get(order.id) ?? [],
              url,
              inPerson: a.inPerson,
            })
          : url;
      if (await copyText(text, what === "dm" ? "Review request DM" : "Review link")) {
        flash(`review-${what}-${order.id}`);
      }
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Couldn't make the review link");
    }
  }

  async function submitImport(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseImportedReview(importForm);
    if (!parsed.ok) {
      pushToast("error", parsed.error);
      return;
    }
    setImporting(true);
    try {
      const saved = await addImportedReview(supabase, parsed.row);
      setReviews((prev) => [saved, ...prev]);
      setImportForm(emptyImport);
      pushToast("success", "Review added and published ✓");
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Couldn't save the review");
    } finally {
      setImporting(false);
    }
  }

  function card(r: ShopReview) {
    const busy = busyId === r.id;
    const replying = replyOpen === r.id;
    return (
      <div
        key={r.id}
        className={`rounded-2xl border p-4 ${
          r.status === "pending" ? "border-amber-400/30 bg-white/5" : "border-white/10 bg-white/5"
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <input
            defaultValue={r.reviewer_name}
            aria-label="Name shown with the review"
            maxLength={60}
            className={`w-44 ${inputClass} py-1`}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== r.reviewer_name) void save(r, { reviewer_name: v });
              else e.target.value = r.reviewer_name;
            }}
          />
          <span className="text-amber-300" aria-label={r.rating ? `${r.rating} stars` : "no stars"}>
            {r.rating ? stars(r.rating) : "no stars"}
          </span>
          <span className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_STYLE[r.status]}`}>
            {r.status}
          </span>
          {r.featured ? (
            <span className="rounded-full border border-sky-400/40 px-2 py-0.5 text-xs text-sky-300">
              featured
            </span>
          ) : null}
          <span className="text-xs text-neutral-400">
            {r.source === "site" ? "left on the site" : `from ${SOURCE_LABELS[r.source]}`}
            {r.source_url ? (
              <>
                {" · "}
                <a
                  href={r.source_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-300 underline-offset-2 hover:underline"
                >
                  original ↗
                </a>
              </>
            ) : null}
          </span>
          <span className="ml-auto text-xs text-neutral-500">
            {r.source === "site" ? timeAgo(r.created_at) : r.reviewed_on}
          </span>
        </div>
        <p className="mt-2 whitespace-pre-line text-sm text-neutral-200">{r.body}</p>
        {boughtList(r.order_id)}
        {r.owner_reply && !replying ? (
          <p className="mt-2 border-l border-white/20 pl-3 text-sm text-neutral-400">
            Your reply: {r.owner_reply}
          </p>
        ) : null}
        {replying ? (
          <textarea
            value={replyDraft}
            onChange={(e) => setReplyDraft(e.target.value)}
            rows={3}
            maxLength={1000}
            placeholder="A short public reply, shown beneath the review…"
            className={`mt-3 w-full max-w-3xl ${inputClass}`}
          />
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {r.status !== "published" ? (
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => save(r, { status: "published" }, "Published ✓")}
            >
              Publish
            </button>
          ) : null}
          {r.status !== "hidden" ? (
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => save(r, { status: "hidden", featured: false }, "Hidden")}
            >
              Hide
            </button>
          ) : null}
          {r.status === "published" ? (
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => save(r, { featured: !r.featured })}
              title="Featured reviews are quoted first on the shop home"
            >
              {r.featured ? "Unfeature" : "Feature"}
            </button>
          ) : null}
          {r.status === "published" ? (
            <button
              type="button"
              className={buttonClass}
              onClick={async () => {
                if (await copyText(publishedReviewUrl(r.id), "Link to this review")) {
                  flash(`review-public-${r.id}`);
                }
              }}
              title="Its place on the shop's reviews page — send it to the buyer"
            >
              {isCopied(`review-public-${r.id}`) ? "Copied!" : "Copy link"}
            </button>
          ) : null}
          {replying ? (
            <>
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={async () => {
                  if (await save(r, { owner_reply: replyDraft.trim() || null }, "Reply saved ✓")) {
                    setReplyOpen(null);
                  }
                }}
              >
                Save reply
              </button>
              <button type="button" className={buttonClass} onClick={() => setReplyOpen(null)}>
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                setReplyOpen(r.id);
                setReplyDraft(r.owner_reply ?? "");
              }}
            >
              {r.owner_reply ? "Edit reply" : "Reply"}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Reviews"
        description="Buyer reviews wait here until you publish them; published ones show on the shop home as a rating and up to three quotes, featured first."
      />

      <h2 className="mt-8 text-xl font-medium">
        To publish{" "}
        {pending.length > 0 ? (
          <span className="text-sm text-amber-400">({pending.length})</span>
        ) : (
          <span className="text-sm text-neutral-400">
            ({published.length} published
            {average != null ? ` · ${average.toFixed(1)} avg` : ""})
          </span>
        )}
      </h2>
      {pending.length > 0 ? (
        <div className="mt-3 grid gap-3">{pending.map(card)}</div>
      ) : (
        <p className="mt-3 text-sm text-neutral-400">No reviews waiting.</p>
      )}

      <h2 className="mt-10 text-xl font-medium">Ask for a review</h2>
      <p className="mt-1 text-sm text-neutral-400">
        Buyers whose boxes went out (or were handed over) in the last 60 days.
        Email buyers get their link automatically 10 days after drop-off. For Reddit buyers, copy a
        ready-to-paste DM with their name, records and link (or just the link). One buyer, two
        orders? Combine them and they share one request and one review.
      </p>
      {askable.length === 0 ? (
        <p className="mt-3 text-sm text-neutral-400">Nobody to ask right now.</p>
      ) : (
        <ul className="mt-3 grid gap-2">
          {askable.map((a) => {
            // Asked already: the link was copied (made then) or emailed.
            // Copying again is fine — it's the same link.
            const asked = a.invite
              ? a.invite.sent_at
                ? `emailed ${timeAgo(a.invite.sent_at)}`
                : `link copied ${timeAgo(a.invite.created_at)}`
              : null;
            return (
              <li
                key={a.order.id}
                className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm ${
                  asked ? "border-emerald-500/20 bg-emerald-500/5" : "border-white/10 bg-white/5"
                }`}
              >
                <span className="font-medium text-white">
                  {buyerLabel(a.order.buyer_username, a.order.buyer_email)}
                </span>
                <span className="text-xs text-neutral-500">
                  {a.members.length > 1
                    ? `orders ${orderNumbers(a.members.map((o) => o.id))}`
                    : `order #${a.order.id}`}{" "}
                  · {a.inPerson ? "handed over" : "dropped off"}{" "}
                  {timeAgo(a.lastSent)}
                </span>
                {asked ? (
                  <span className="rounded-full border border-emerald-500/40 px-2 py-0.5 text-xs text-emerald-300">
                    ✓ Asked · {asked}
                  </span>
                ) : (
                  <span className="text-xs text-neutral-400">
                    {a.onHold
                      ? "on hold · a box hasn't reached the buyer"
                      : a.autoEmailOn
                      ? `emails ${new Date(a.autoEmailOn).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
                      : "not asked yet · no email on file"}
                  </span>
                )}
                <button
                  type="button"
                  className={`ml-auto ${smallButtonClass}`}
                  onClick={() => copyAsk(a, "dm")}
                  title="Copies a ready-to-paste DM with their name, records and review link"
                >
                  {isCopied(`review-dm-${a.order.id}`)
                    ? "Copied!"
                    : asked
                      ? "Copy DM again"
                      : "Copy review DM"}
                </button>
                <button
                  type="button"
                  className={smallButtonClass}
                  onClick={() => copyAsk(a, "link")}
                  title={asked ? "Same link as before" : "Just the review link"}
                >
                  {isCopied(`review-link-${a.order.id}`) ? "Copied!" : "Link only"}
                </button>
                <CombineControl order={a.order} variant="row" />
                {boughtList(a.order.id)}
              </li>
            );
          })}
        </ul>
      )}

      <h2 className="mt-10 text-xl font-medium">
        <button
          type="button"
          onClick={() => setImportOpen((v) => !v)}
          aria-expanded={importOpen}
          className="text-left transition hover:text-amber-200"
        >
          Add a review from Discogs, eBay or Reddit {importOpen ? "▾" : "▸"}
        </button>
      </h2>
      {importOpen ? (
        <form onSubmit={submitImport} className="mt-3 grid max-w-3xl gap-2">
          <div className="flex flex-wrap gap-2">
            <select
              value={importForm.source}
              onChange={(e) => setImportForm({ ...importForm, source: e.target.value })}
              className={inputClass}
              aria-label="Where it was left"
            >
              {IMPORT_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABELS[s] === "elsewhere" ? "Other" : SOURCE_LABELS[s]}
                </option>
              ))}
            </select>
            <input
              value={importForm.reviewerName}
              onChange={(e) => setImportForm({ ...importForm, reviewerName: e.target.value })}
              placeholder="Name or handle"
              maxLength={60}
              className={`w-48 ${inputClass}`}
            />
            <select
              value={importForm.rating}
              onChange={(e) => setImportForm({ ...importForm, rating: e.target.value })}
              className={inputClass}
              aria-label="Stars"
            >
              {["5", "4", "3", "2", "1"].map((n) => (
                <option key={n} value={n}>
                  {stars(Number(n))}
                </option>
              ))}
              <option value="">No stars</option>
            </select>
            <input
              type="date"
              value={importForm.reviewedOn}
              onChange={(e) => setImportForm({ ...importForm, reviewedOn: e.target.value })}
              className={inputClass}
              aria-label="Date left"
            />
          </div>
          <input
            value={importForm.sourceUrl}
            onChange={(e) => setImportForm({ ...importForm, sourceUrl: e.target.value })}
            placeholder="Link to the original (optional)"
            className={inputClass}
          />
          <textarea
            value={importForm.body}
            onChange={(e) => setImportForm({ ...importForm, body: e.target.value })}
            rows={3}
            maxLength={1200}
            placeholder="What they wrote"
            className={inputClass}
          />
          <div>
            <button type="submit" className={buttonClass} disabled={importing}>
              {importing ? "Saving…" : "Add and publish"}
            </button>
          </div>
        </form>
      ) : null}

      {shown.length > 0 || hiddenCount > 0 ? (
        <>
          <h2 className="mt-10 flex flex-wrap items-baseline gap-3 text-xl font-medium">
            All reviews
            {hiddenCount > 0 ? (
              <button
                type="button"
                className="text-sm font-normal text-neutral-400 hover:text-neutral-200"
                onClick={() => setShowHidden((v) => !v)}
              >
                {showHidden ? "Hide hidden" : `Show ${hiddenCount} hidden`}
              </button>
            ) : null}
          </h2>
          <div className="mt-3 grid gap-3">{shown.map(card)}</div>
        </>
      ) : null}
    </>
  );
}
