"use client";

import { useEffect, useMemo, useState } from "react";
import { fetchBundleDeal, type BundleDeal } from "@/lib/bundle-deal";
import Link from "next/link";
import type { DbRecord, RedditPost } from "@/lib/supabase";
import {
  PRICE_HOLD_DAYS,
  REDDIT_BODY_LIMIT,
  heldPrices,
  holdDateText,
  newPostTag,
  holdEnd,
  forSaleOnShop,
  interestPicks,
  pickWeekly,
  postHoldActive,
  offerable,
  redditMarkdown,
  dealForPost,
  redditStaleMarkdown,
  redditUpdateMarkdown,
  redditWeeklyMarkdown,
} from "@/lib/admin/reddit";
import {
  INTEREST_POSTS,
  recentInterest,
  redditReport,
} from "@/lib/admin/reddit-report";
import { useAdmin, useSlice } from "../_shell/admin-provider";
import { buttonClass, inputClass, useCopied } from "../_shell/ui";
import { PostReport } from "./post-report";

// Reddit tools: build the weekly picks post or the full list, whose prices
// are then held for a week (lib/admin/reddit.ts), keep the active post URL,
// and manage the post archive (update / retire bodies, releasing a hold early).
export function RedditPage() {
  const {
    supabase,
    records,
    market,
    redditPosts,
    setRedditPosts,
    visits,
    events,
    postUrl,
    setPostUrl,
    postedInfo,
    setPostedInfo,
    weeklyIds,
    setWeeklyIds,
    setSelectionMode,
    pushToast,
    copyText,
    confirm,
  } = useAdmin();

  useSlice("market");
  const archiveStatus = useSlice("redditPosts");
  // What visitors from the last posts opened: it steers the pick and the
  // title (lib/admin/reddit.ts). The same numbers as the report below.
  const clickStatuses = [useSlice("visits"), useSlice("events"), archiveStatus];
  const clicksReady = clickStatuses.every((s) => s === "loaded");
  const interest = useMemo(
    () => recentInterest(redditReport(redditPosts, visits, events)),
    [redditPosts, visits, events]
  );
  const byId = useMemo(
    () => new Map(records.map((r) => [r.id, r])),
    [records]
  );
  // The weekly picks (their own selection, apart from the sale desk), minus sold.
  const saleRecords = useMemo(
    () => records.filter((r) => weeklyIds.has(r.id) && !r.sold),
    [records, weeklyIds]
  );

  // The bundle deal set on the Settings page, loaded up front: the copy
  // buttons can't wait on a network call (Safari drops the clipboard).
  const [bundleDeal, setBundleDeal] = useState<BundleDeal | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchBundleDeal(supabase)
      .then((d) => {
        if (!cancelled) setBundleDeal(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [supabase]);
  const postDeal = dealForPost(bundleDeal);

  const [postUrlStatus, setPostUrlStatus] = useState<"idle" | "saved">("idle");
  // Which copy button just fired: "table", "weekly", "update", or
  // `retire-${postId}` / `update-${postId}` in the archive.
  const { isCopied, flash } = useCopied();
  // Per-row URL drafts for the archived Reddit posts.
  const [archiveUrlEdits, setArchiveUrlEdits] = useState<
    Record<number, string>
  >({});

  // The archive lists whole posts; update repastes hang off them as children.
  const topLevelPosts = redditPosts.filter((p) => p.parent_id === null);
  const newestPost = topLevelPosts[0] ?? null; // redditPosts is created_at desc
  // Retire banners point here — the newest archived post's URL, falling back
  // to the legacy "Active Reddit post" setting during the transition.
  const newestUrl = (newestPost?.reddit_url ?? postUrl).trim();

  // Posts still promising their prices, and how many unsold records that
  // covers (a record in two posts counts once).
  const holds = topLevelPosts.filter((p) => postHoldActive(p));
  const heldCount = [...heldPrices(holds).keys()].filter(
    (id) => byId.get(id) && !byId.get(id)!.sold
  ).length;

  // What "Copy full catalog table" would copy now, so its size shows before the click.
  const fullPreview = useMemo(
    () =>
      redditMarkdown(records, undefined, "0000-aaaa", {
        until: holdEnd().toISOString(),
      }),
    [records]
  );
  const fullCount = records.filter((r) => offerable(r)).length;
  const fullTooLong = fullPreview.length > REDDIT_BODY_LIMIT;

  function warnIfOverRedditLimit(md: string) {
    if (md.length > REDDIT_BODY_LIMIT) {
      pushToast(
        "error",
        `Post body is ${md.length.toLocaleString()} characters — over Reddit's ${REDDIT_BODY_LIMIT.toLocaleString()} limit. Trim the list before posting.`
      );
    }
  }

  // Save a copied post to the archive. Always called AFTER the clipboard
  // write — Safari drops the clipboard permission if the user gesture has to
  // wait on a network call first.
  async function archivePost(
    kind: RedditPost["kind"],
    title: string | null,
    body: string,
    recordIds: number[],
    parentId: number | null = null,
    holdUntil: string | null = null,
    tag: string | null = null
  ): Promise<RedditPost | null> {
    const { data, error } = await supabase
      .from("reddit_posts")
      .insert({
        kind,
        title,
        body,
        record_ids: recordIds,
        parent_id: parentId,
        // Weekly and full-list posts promise their prices; updates don't.
        ...(holdUntil ? { hold_until: holdUntil } : {}),
        // An update repaste carries its parent's tag in the links.
        ...(tag ? { tag } : {}),
      })
      .select("*")
      .single();
    if (error || !data) {
      pushToast(
        "error",
        `Copied, but archiving the post failed${
          holdUntil ? " — so its prices are NOT held" : ""
        }: ${error?.message ?? "no row returned"}`
      );
      return null;
    }
    setRedditPosts((prev) => [data as RedditPost, ...prev]);
    return data as RedditPost;
  }

  // End a post's price hold now (its records can be repriced again). Used
  // for the Release button and for drafts a newer copy replaces.
  async function endHold(posts: RedditPost[]): Promise<boolean> {
    if (posts.length === 0) return true;
    const hold_until = new Date().toISOString();
    const ids = posts.map((p) => p.id);
    const { error } = await supabase
      .from("reddit_posts")
      .update({ hold_until })
      .in("id", ids);
    if (error) {
      pushToast("error", `Releasing the price hold failed: ${error.message}`);
      return false;
    }
    setRedditPosts((prev) =>
      prev.map((p) => (ids.includes(p.id) ? { ...p, hold_until } : p))
    );
    return true;
  }

  async function releaseHold(post: RedditPost) {
    if (!post.hold_until) return;
    const ok = await confirm(
      `Release the price hold on this post? Its ${post.record_ids.length} records were promised at their current prices through ${holdDateText(post.hold_until)} — after this the daily run and you can change them. If the post is still up on Reddit, paste its retire or update body so it stops promising them.`,
      "Release hold"
    );
    if (!ok) return;
    if (await endHold([post])) pushToast("success", "Price hold released ✓");
  }

  // r/vinylcollectors readers (and mods) see every live post; keep one of
  // each kind up at a time. Copying a new post is fine — just remember to
  // retire the old one once the new one is posted.
  function warnIfStillLive(kind: "full" | "weekly") {
    const live = topLevelPosts.find(
      (p) => p.kind === kind && !p.retired_at && p.reddit_url
    );
    if (!live) return;
    pushToast(
      "info",
      `Your ${kind === "full" ? "full catalog" : "weekly"} post from ${new Date(
        live.created_at
      ).toLocaleDateString()} is still live — once this one is up, copy its retire body so only one stays live.`
    );
  }

  // Earlier copies of a kind that never went up (no URL saved). A new copy
  // replaces them, so their holds shouldn't linger.
  const heldDrafts = (kind: "full" | "weekly") =>
    topLevelPosts.filter(
      (p) => p.kind === kind && !p.reddit_url && postHoldActive(p)
    );

  async function copyRedditTable() {
    const listedIds = records.filter((r) => offerable(r)).map((r) => r.id);
    if (listedIds.length === 0) return;
    // The post promises these prices for a week; the archive row carries
    // the same date, which is what actually holds them.
    const holdUntil = holdEnd().toISOString();
    const tag = newPostTag();
    const md = redditMarkdown(records, undefined, tag, { until: holdUntil });
    // Refuse before anything is saved: a post Reddit won't take must not
    // hold the whole shop's prices.
    if (md.length > REDDIT_BODY_LIMIT) {
      pushToast(
        "error",
        `Not copied: the list is ${md.length.toLocaleString()} characters, over Reddit's ${REDDIT_BODY_LIMIT.toLocaleString()} limit. No prices were held.`
      );
      return;
    }
    warnIfStillLive("full");
    const drafts = heldDrafts("full");
    if (await copyText(md, "Copy the Reddit table")) {
      flash("table");
    }
    const saved = await archivePost(
      "full",
      md.split("\n")[0],
      md,
      listedIds,
      null,
      holdUntil,
      tag
    );
    if (!saved) return;
    await endHold(drafts);
    pushToast(
      "success",
      `Prices on all ${listedIds.length} records in the list are held through ${holdDateText(holdUntil)}. Copied by mistake? Release the hold.`,
      {
        label: "Release hold",
        onClick: () => {
          void endHold([saved]).then((ok) => {
            if (ok) pushToast("success", "Price hold released ✓");
          });
        },
      }
    );
  }

  // Seed the weekly post (see pickWeekly for the ranking rules).
  function randomizeWeeklyPicks() {
    const picks = pickWeekly(records, market, postedInfo.ids, { interest });
    const { carried, found } = interestPicks(records, interest);
    setWeeklyIds(new Set(picks.map((r) => r.id)));
    setSelectionMode("weekly");
    const byClicks = !clicksReady
      ? " The visit counts haven't loaded, so clicks were left out. Pick again in a moment to use them."
      : carried.length + found.length > 0
        ? ` ${carried.length} back by clicks, ${found.length} found on the shop by Reddit visitors.`
        : " No record had enough clicks to come back.";
    pushToast(
      "info",
      `${picks.length} picked.${byClicks} Adjust them on the Catalog page if you like, then copy the weekly post here.`
    );
  }

  async function copyWeeklyPost() {
    const picks = records.filter((r) => weeklyIds.has(r.id) && offerable(r));
    if (picks.length === 0) return;
    const skipped = records.filter(
      (r) => weeklyIds.has(r.id) && !r.sold && !offerable(r)
    ).length;
    if (skipped > 0) {
      pushToast(
        "info",
        `Left out ${skipped} pick${skipped === 1 ? "" : "s"} that are hidden, held, on an invoice or Top Shelf.`
      );
    }
    warnIfStillLive("weekly");
    const liveCount = records.filter((r) => forSaleOnShop(r)).length;
    // The post promises these prices for a week; the archive row carries
    // the same date, which is what actually holds them.
    const holdUntil = holdEnd().toISOString();
    const tag = newPostTag();
    const md = redditWeeklyMarkdown(
      picks,
      liveCount,
      market,
      { until: holdUntil },
      tag,
      bundleDeal,
      interest
    );
    const drafts = heldDrafts("weekly");
    // Copy before the settings round-trip — Safari drops the clipboard
    // permission if the user gesture has to wait on a network call.
    if (await copyText(md, "Copy the weekly post")) {
      flash("weekly");
    }
    warnIfOverRedditLimit(md);
    await savePostedIds(picks.map((r) => r.id));
    const saved = await archivePost(
      "weekly",
      md.split("\n")[0],
      md,
      picks.map((r) => r.id),
      null,
      holdUntil,
      tag
    );
    if (!saved) return;
    await endHold(drafts);
    pushToast(
      "success",
      `Prices on these ${picks.length} records are held through ${holdDateText(holdUntil)}.`
    );
  }

  async function savePostedIds(ids: number[]) {
    const posted_at = new Date().toISOString();
    const { data, error } = await supabase
      .from("settings")
      .update({ value: JSON.stringify({ ids, posted_at }) })
      .eq("key", "reddit_post_records")
      .select("key");
    if (error || !data?.length) {
      pushToast(
        "error",
        error?.message ??
          "Couldn't save the posted record list — the reddit_post_records settings row is missing."
      );
      return;
    }
    setPostedInfo({ ids, posted_at });
  }

  // Resolve archived record ids against the live table — records deleted
  // since the post went up just drop out of the list.
  function resolvePostedRecords(ids: number[]): DbRecord[] {
    const lookup = new Map(records.map((r) => [r.id, r]));
    return ids
      .map((id) => lookup.get(id))
      .filter((r): r is DbRecord => Boolean(r));
  }

  async function copyUpdatePost() {
    const posted = resolvePostedRecords(postedInfo.ids);
    if (posted.length === 0) return;
    // The archived post this refreshes, when one exists (the live post may
    // predate the archive) — it carries the price hold the body restates.
    const idsKey = [...postedInfo.ids].sort((a, b) => a - b).join(",");
    const parent =
      topLevelPosts.find(
        (p) =>
          [...p.record_ids].sort((a, b) => a - b).join(",") === idsKey
      ) ?? null;
    const md = redditUpdateMarkdown(posted, parent ?? undefined, { deal: bundleDeal });
    if (await copyText(md, "Copy the post update")) {
      flash("update");
    }
    await archivePost(
      "update",
      null,
      md,
      posted.map((r) => r.id),
      parent?.id ?? null
    );
  }

  // Generate the "this post is outdated" body for a superseded post and
  // stamp it retired. Re-copying any time is fine — it refreshes the sold
  // strikethroughs and the newest-post link.
  async function copyRetireBody(post: RedditPost) {
    const posted = resolvePostedRecords(post.record_ids);
    if (posted.length === 0 || !newestUrl) return;
    const md = redditStaleMarkdown(post, posted, newestUrl);
    if (await copyText(md, "Copy the retire body")) {
      flash(`retire-${post.id}`);
    }
    const retired_at = new Date().toISOString();
    const { error } = await supabase
      .from("reddit_posts")
      .update({ retired_at })
      .eq("id", post.id);
    if (error) {
      pushToast("error", `Marking the post retired failed: ${error.message}`);
      return;
    }
    setRedditPosts((prev) =>
      prev.map((p) => (p.id === post.id ? { ...p, retired_at } : p))
    );
  }

  // Refresh an archived post's body (sold rows struck out) without retiring
  // it — the same repaste as "Copy post update", but for any archived post.
  async function copyArchivedUpdateBody(post: RedditPost) {
    const posted = resolvePostedRecords(post.record_ids);
    if (posted.length === 0) return;
    const md = redditUpdateMarkdown(posted, post, { deal: bundleDeal });
    if (await copyText(md, "Copy the update body")) {
      flash(`update-${post.id}`);
    }
    warnIfOverRedditLimit(md);
    await archivePost("update", null, md, posted.map((r) => r.id), post.id);
  }

  async function saveArchivedPostUrl(post: RedditPost) {
    const url = (archiveUrlEdits[post.id] ?? post.reddit_url ?? "").trim();
    const { error } = await supabase
      .from("reddit_posts")
      .update({ reddit_url: url || null })
      .eq("id", post.id);
    if (error) {
      pushToast("error", `Saving the post URL failed: ${error.message}`);
      return;
    }
    setRedditPosts((prev) =>
      prev.map((p) => (p.id === post.id ? { ...p, reddit_url: url || null } : p))
    );
    // The newest post is what buyers should land on — keep the legacy
    // settings pointer (public page + fulfillment default) in sync with it.
    if (post.id === newestPost?.id && url) {
      setPostUrl(url);
      const { error: settingsError } = await supabase
        .from("settings")
        .update({ value: url })
        .eq("key", "reddit_post_url");
      if (settingsError) {
        pushToast(
          "error",
          `Saved to the archive, but syncing the active post URL failed: ${settingsError.message}`
        );
        return;
      }
    }
    pushToast("success", "Post URL saved ✓");
  }

  async function savePostUrl() {
    const { error } = await supabase
      .from("settings")
      .update({ value: postUrl.trim() })
      .eq("key", "reddit_post_url");
    if (error) {
      pushToast("error", `Saving the post URL failed: ${error.message}`);
      return;
    }
    setPostUrlStatus("saved");
    setTimeout(() => setPostUrlStatus("idle"), 2000);
  }

  return (
    <>
      <h1 className="mt-6 text-3xl font-semibold">Reddit</h1>
        <p className="mt-1 text-sm text-neutral-400">
          For a short post, &ldquo;Pick 20: clicks,
          drops + scarce&rdquo; chooses the records: first what visitors
          from your last {INTEREST_POSTS} posts opened (posted records that
          drew looks come back, and so do records they found on the shop),
          then the biggest recent price drops, then highest Discogs
          want/have ratio. The title names the two most opened picks and
          one record those posts didn&rsquo;t show. &ldquo;Adjust picks on
          Catalog&rdquo; lets you tick or untick them in the
          &ldquo;Sel&rdquo; column. &ldquo;Copy weekly post&rdquo; then
          writes the post and{" "}
          <strong className="text-neutral-200">
            holds those prices for {PRICE_HOLD_DAYS} days
          </strong>
          : the post names the date, says prices may change after it, and
          sends readers to the site for everything else. Until then the
          daily price run and the Catalog leave those records&rsquo; prices
          alone. Every record outside a holding post can be repriced freely.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={randomizeWeeklyPicks}
            className={buttonClass}
            title="Selects up to 5 posted records that Reddit visitors opened most and up to 3 they found on the shop, then up to 10 of the biggest price drops from the last two weeks, then fills to 20 with the highest Discogs want/have ratio, scarcest first on ties (skips sold, on-hold, and last week's other picks) — adjust with the Sel checkboxes"
          >
            Pick 20: clicks, drops + scarce
          </button>
          <Link
            href="/admin/catalog"
            onClick={() => setSelectionMode("weekly")}
            className="text-sm text-neutral-400 underline underline-offset-2 transition hover:text-white"
            title="Turns the Catalog's Sel checkboxes into weekly picks until you click Done picking there"
          >
            Adjust picks on Catalog
          </Link>
          <button
            type="button"
            onClick={copyWeeklyPost}
            className={buttonClass}
            disabled={saleRecords.length === 0}
            title="Builds the weekly post from the weekly picks"
          >
            {isCopied("weekly")
              ? "Copied!"
              : `Copy weekly post (${saleRecords.length} picked)`}
          </button>
          <button
            type="button"
            onClick={copyUpdatePost}
            className={buttonClass}
            disabled={postedInfo.ids.length === 0}
            title="Regenerates the last copied weekly post with sold records crossed out — paste over the live post's body"
          >
            {isCopied("update")
              ? "Copied!"
              : `Copy post update${
                  postedInfo.ids.length
                    ? ` (${postedInfo.ids.filter((id) => byId.get(id)?.sold).length} sold / ${postedInfo.ids.length} posted)`
                    : ""
                }`}
          </button>
        </div>
        {saleRecords.length > 0 &&
        (saleRecords.length < 10 || saleRecords.length > 20) ? (
          <p className="mt-2 text-xs text-amber-400">
            Tip: 10&ndash;20 records works well for a weekly post — you have{" "}
            {saleRecords.length} picked.
          </p>
        ) : null}
        {postDeal ? (
          <p className="mt-2 text-xs text-emerald-300">
            Bundle deal set ({postDeal.from} to {postDeal.until}): the weekly
            post and its title will carry the deal line.
          </p>
        ) : null}
        {holds.length > 0 ? (
          <div className="mt-4 max-w-3xl rounded-2xl border border-sky-400/25 bg-sky-400/5 p-4 text-sm">
            <p className="font-medium text-sky-200">
              Prices held: {heldCount} record{heldCount === 1 ? "" : "s"}
            </p>
            <ul className="mt-1 text-neutral-300">
              {holds.map((p) => (
                <li key={p.id}>
                  Post of {new Date(p.created_at).toLocaleDateString()} —{" "}
                  {p.record_ids.length} records, through{" "}
                  {holdDateText(p.hold_until as string)}
                  {p.reddit_url ? "" : " (no URL saved yet)"}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-neutral-400">
              A hold ends on its date, when you copy the post&rsquo;s retire
              body, or with &ldquo;Release price hold&rdquo; on the post
              below.
            </p>
          </div>
        ) : null}
        {postedInfo.posted_at ? (
          <p className="mt-2 text-xs text-neutral-500">
            Current post: {postedInfo.ids.length} records, copied{" "}
            {new Date(postedInfo.posted_at).toLocaleDateString()}.
          </p>
        ) : null}

        <PostReport />

        <h3 className="mt-8 text-lg font-medium">Active Reddit post</h3>
        <p className="mt-1 text-sm text-neutral-400">
          Paste the URL of your current sale post. Buyers then get a
          &ldquo;Comment on the post&rdquo; button that copies a &ldquo;Sent
          you a DM&rdquo; comment and opens the post. Kept in sync
          automatically when you save the URL on the newest archived post
          below.
        </p>
        <div className="mt-3 flex max-w-2xl flex-col gap-2 sm:flex-row">
          <input
            type="url"
            value={postUrl}
            onChange={(e) => setPostUrl(e.target.value)}
            placeholder="https://www.reddit.com/r/VinylCollectors/comments/…"
            className={`flex-1 ${inputClass}`}
          />
          <button type="button" onClick={savePostUrl} className={buttonClass}>
            {postUrlStatus === "saved" ? "Saved!" : "Save"}
          </button>
        </div>

        <h3 className="mt-8 text-lg font-medium">Full catalog table</h3>
        <p className="mt-1 text-sm text-neutral-400">
          Every record a post may offer, in one table, each title linked to
          its page on the shop. Copying it{" "}
          <strong className="text-neutral-200">
            holds all of those prices for {PRICE_HOLD_DAYS} days
          </strong>
          , so copy it when you are ready to post, then save the
          post&rsquo;s URL below. A new copy replaces an earlier one that has
          no URL saved. When the hold ends, paste the update body so the post
          shows current prices.
        </p>
        <p
          className={`mt-2 text-xs ${fullTooLong ? "text-amber-400" : "text-neutral-500"}`}
        >
          {fullCount} records, {fullPreview.length.toLocaleString()} of{" "}
          {REDDIT_BODY_LIMIT.toLocaleString()} characters
          {fullTooLong ? ". Too long for Reddit, so it can't be copied." : "."}
        </p>
        <div className="mt-3">
          <button type="button" onClick={copyRedditTable} className={buttonClass} disabled={fullCount === 0 || fullTooLong}>
            {isCopied("table") ? "Copied!" : "Copy full catalog table"}
          </button>
        </div>

        <h3 className="mt-8 text-lg font-medium">Post archive</h3>
        <p className="mt-1 text-sm text-neutral-400">
          Every copied post lands here (r/VinylCollectors doesn&rsquo;t allow
          deleting posts). After posting, paste the post&rsquo;s URL into its
          row. When a new post goes up, use &ldquo;Copy retire body&rdquo; on
          the older posts and paste it over their body on Reddit — it keeps
          the original table, strikes out anything sold, links readers to
          the newest post, and ends the old post&rsquo;s price hold.
        </p>
        {topLevelPosts.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-500">
            {archiveStatus === "loading"
              ? "Loading…"
              : "No archived posts yet — the next post you copy will appear here."}
          </p>
        ) : (
          <div className="mt-3 flex max-w-3xl flex-col gap-3">
            {topLevelPosts.map((post) => {
              const isCurrent = post.id === newestPost?.id;
              const soldCount = post.record_ids.filter(
                (id) => byId.get(id)?.sold
              ).length;
              const updateCount = redditPosts.filter(
                (p) => p.parent_id === post.id
              ).length;
              const urlDraft =
                archiveUrlEdits[post.id] ?? post.reddit_url ?? "";
              return (
                <div
                  key={post.id}
                  className="rounded-2xl border border-white/10 bg-white/5 p-4"
                >
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="rounded-full border border-white/15 px-2 py-0.5 text-xs uppercase tracking-wide text-neutral-300">
                      {post.kind === "full" ? "Full catalog" : "Weekly"}
                    </span>
                    <span className="text-neutral-300">
                      {new Date(post.created_at).toLocaleDateString()}
                    </span>
                    <span className="text-neutral-500">
                      {post.record_ids.length} records
                      {soldCount ? ` · ${soldCount} now sold` : ""}
                      {updateCount
                        ? ` · ${updateCount} update${updateCount === 1 ? "" : "s"}`
                        : ""}
                    </span>
                    {isCurrent ? (
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">
                        Current
                      </span>
                    ) : null}
                    {postHoldActive(post) ? (
                      <span className="rounded-full bg-sky-400/15 px-2 py-0.5 text-xs text-sky-200">
                        Prices held through{" "}
                        {holdDateText(post.hold_until as string)}
                      </span>
                    ) : post.hold_until ? (
                      <span className="rounded-full border border-white/10 px-2 py-0.5 text-xs text-neutral-400">
                        Price hold ended
                      </span>
                    ) : null}
                    {post.retired_at ? (
                      <span
                        className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300"
                        title={`Retire body copied ${new Date(post.retired_at).toLocaleDateString()}`}
                      >
                        Retired
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="url"
                      value={urlDraft}
                      onChange={(e) =>
                        setArchiveUrlEdits((prev) => ({
                          ...prev,
                          [post.id]: e.target.value,
                        }))
                      }
                      placeholder="https://www.reddit.com/r/VinylCollectors/comments/…"
                      className={`flex-1 ${inputClass}`}
                    />
                    <button
                      type="button"
                      onClick={() => saveArchivedPostUrl(post)}
                      className={buttonClass}
                    >
                      Save URL
                    </button>
                    {post.reddit_url ? (
                      <a
                        href={post.reddit_url}
                        target="_blank"
                        rel="noreferrer"
                        className={`${buttonClass} text-center`}
                      >
                        Open ↗
                      </a>
                    ) : null}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyRetireBody(post)}
                      className={buttonClass}
                      disabled={isCurrent || !newestUrl}
                      title={
                        isCurrent
                          ? "This is the current post — retire it after the next post goes up"
                          : !newestUrl
                            ? "Save the newest post's URL first so the banner has somewhere to point"
                            : "Copies the outdated-post body — paste it over this post's body on Reddit. Ends this post's price hold."
                      }
                    >
                      {isCopied(`retire-${post.id}`)
                        ? "Copied!"
                        : `Copy retire body${soldCount ? ` (${soldCount} sold)` : ""}`}
                    </button>
                    <button
                      type="button"
                      onClick={() => copyArchivedUpdateBody(post)}
                      className={buttonClass}
                      title="Copies this post's body with sold records crossed out — paste over the post's body on Reddit"
                    >
                      {isCopied(`update-${post.id}`)
                        ? "Copied!"
                        : "Copy update body"}
                    </button>
                    {postHoldActive(post) ? (
                      <button
                        type="button"
                        onClick={() => releaseHold(post)}
                        className={buttonClass}
                        title="Ends this post's price hold now, so its records can be repriced. Retiring the post does the same."
                      >
                        Release price hold
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
    </>
  );
}
