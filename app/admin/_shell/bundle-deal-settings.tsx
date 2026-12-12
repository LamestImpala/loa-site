"use client";

import { useEffect, useState } from "react";
import { useAdmin } from "./admin-provider";
import { buttonClass, inputClass } from "./ui";
import { formatDayRange, isIsoDay } from "@/lib/shipping-pause";
import {
  BUNDLE_DEAL_KEY,
  DEAL_CREDIT_NOTE,
  DEAL_MIN_RECORDS,
  DEAL_PERCENT,
  isBundleDealOn,
  parseBundleDeal,
  upcomingBundleDeal,
  type BundleDeal,
} from "@/lib/bundle-deal";

const labelClass = "flex flex-col gap-1 text-sm text-neutral-400";

// The weekend bundle deal's window: two days saved as JSON in
// settings.bundle_deal (see lib/bundle-deal.ts). The row is seeded by the
// 20261212 migration, which also teaches the request trigger the deal; the
// admin policy only allows UPDATE, so until that migration runs the
// section says so and can't switch anything on.
export function BundleDealSection() {
  const { supabase, pushToast } = useAdmin();
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [load, setLoad] = useState<"loading" | "ready" | "missing">("loading");
  const [saved, setSaved] = useState<BundleDeal | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("settings")
        .select("value")
        .eq("key", BUNDLE_DEAL_KEY)
        .maybeSingle();
      if (cancelled) return;
      if (error || !data) {
        setLoad("missing");
        return;
      }
      const d = parseBundleDeal((data as { value: string | null }).value);
      setSaved(d);
      if (d) {
        setFrom(d.from);
        setUntil(d.until);
      }
      setLoad("ready");
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase]);

  const draft = parseBundleDeal(JSON.stringify({ from, until }));
  const problem =
    !from && !until
      ? ""
      : !isIsoDay(from) || !isIsoDay(until)
        ? "Pick the first and last day of the deal."
        : from > until
          ? "“Last day” can’t be before “First day”."
          : "";
  const draftOver = draft ? !upcomingBundleDeal(draft) : false;
  const savedOn = isBundleDealOn(saved);
  const savedUpcoming = saved ? upcomingBundleDeal(saved) : null;

  async function write(value: string) {
    setBusy(true);
    const { data, error } = await supabase
      .from("settings")
      .update({ value })
      .eq("key", BUNDLE_DEAL_KEY)
      .select("key");
    setBusy(false);
    if (error || !data?.length) {
      pushToast("error", error?.message ?? "Couldn't save: the bundle_deal settings row is missing.");
      return false;
    }
    return true;
  }

  async function save() {
    if (!draft) {
      pushToast("error", problem || "Pick the dates first.");
      return;
    }
    if (await write(JSON.stringify(draft))) {
      setSaved(draft);
      pushToast(
        "success",
        draftOver
          ? "Saved, but those dates are already past, so the deal is off."
          : "Bundle deal saved. The shop shows it within a minute."
      );
    }
  }

  async function turnOff() {
    if (await write("")) {
      setSaved(null);
      setFrom("");
      setUntil("");
      pushToast("success", "Bundle deal turned off.");
    }
  }

  return (
    <>
      <h2 className="mt-10 text-xl font-medium">Weekend bundle deal</h2>
      <p className="mt-1 text-sm text-neutral-400">
        {DEAL_PERCENT}% off an order of {DEAL_MIN_RECORDS} or more records, from the start
        of the first day to the end of the last day, Phoenix time. Top Shelf
        records count; posters and equipment don&rsquo;t count and get no
        discount. Listed prices don&rsquo;t change. While it&rsquo;s on, the
        bundle bar and the request show the deal and the lower total, the
        request is saved at that total, and the Sell card starts with the
        deal as its credit (&ldquo;{DEAL_CREDIT_NOTE}&rdquo;). A request
        that arrives by the end of the last day keeps the deal.
      </p>
      {load === "missing" ? (
        <p className="mt-3 text-sm text-red-400">
          The <code>bundle_deal</code> settings row is missing. Run
          supabase/migrations/20261212_bundle_deal.sql first.
        </p>
      ) : (
        <div className="mt-3 flex max-w-2xl flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={labelClass}>
              First day
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className={inputClass}
                disabled={load !== "ready"}
              />
            </label>
            <label className={labelClass}>
              Last day
              <input
                type="date"
                value={until}
                min={from || undefined}
                onChange={(e) => setUntil(e.target.value)}
                className={inputClass}
                disabled={load !== "ready"}
              />
            </label>
          </div>
          {draft ? (
            <p className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-neutral-200">
              <span className="text-neutral-500">On </span>
              {formatDayRange(draft.from, draft.until)}
              <span className="text-neutral-500">
                , through the end of the last day. A bundle of {DEAL_MIN_RECORDS}+ records shows:{" "}
              </span>
              Bundle deal: {DEAL_PERCENT}% off {DEAL_MIN_RECORDS}+ records, -$X
            </p>
          ) : problem ? (
            <p className="text-sm text-red-400">{problem}</p>
          ) : null}
          {draft && draftOver ? (
            <p className="text-sm text-yellow-400">Those dates are already past, so the deal stays off.</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={save}
              className={buttonClass}
              disabled={busy || load !== "ready" || !draft}
            >
              {busy ? "Saving…" : "Save bundle deal"}
            </button>
            <button
              type="button"
              onClick={turnOff}
              className={buttonClass}
              disabled={busy || load !== "ready" || (!saved && !from && !until)}
            >
              Turn off
            </button>
            <span className="text-sm text-neutral-500">
              {load === "loading"
                ? "Loading…"
                : savedOn && saved
                  ? `On now: ${formatDayRange(saved.from, saved.until)}.`
                  : savedUpcoming
                    ? `Starts ${formatDayRange(savedUpcoming.from, savedUpcoming.from)}.`
                    : saved
                      ? "A past deal is saved; it is off."
                      : "Off."}
            </span>
          </div>
        </div>
      )}
    </>
  );
}
