"use client";

import { Fragment, useMemo, useState } from "react";
import { CREDIT_DAYS, REPORT_DAYS, redditReport } from "@/lib/admin/reddit-report";
import { DONT_COUNT_URL } from "@/lib/no-track";
import { itemName } from "@/lib/items";
import { useAdmin, useSlice } from "../_shell/admin-provider";

// Reddit counts views; this counts who came to the shop from each post and
// what they did there (lib/admin/reddit-report.ts).
export function PostReport() {
  const { records, redditPosts, visits, events } = useAdmin();
  const statuses = [useSlice("redditPosts"), useSlice("visits"), useSlice("events")];
  const report = useMemo(
    () => redditReport(redditPosts, visits, events),
    [redditPosts, visits, events]
  );
  const byId = useMemo(() => new Map(records.map((r) => [r.id, r])), [records]);
  const [openId, setOpenId] = useState<number | null>(null);

  const failed = statuses.includes("error");
  const ready = statuses.every((s) => s === "loaded");
  const anyByDate = report.rows.some((r) => r.byDate);
  const num = "py-2 pl-4 text-right tabular-nums";

  return (
    <section aria-labelledby="post-report">
      <h3 id="post-report" className="mt-8 text-lg font-medium">
        What each post brought
      </h3>
      <p className="mt-1 max-w-3xl text-sm text-neutral-400">
        People who came to the shop from each post in the last {REPORT_DAYS}{" "}
        days, and what they did within {CREDIT_DAYS} days of arriving. Someone
        who messages you on Reddit without opening the shop isn&rsquo;t here.
      </p>
      {failed ? (
        <p className="mt-3 text-sm text-amber-400">
          The visits didn&rsquo;t load, so there is nothing to count. Use
          Refresh to try again.
        </p>
      ) : !ready ? (
        <p className="mt-3 text-sm text-neutral-500">Loading…</p>
      ) : report.rows.length === 0 ? (
        <p className="mt-3 text-sm text-neutral-500">
          No posts to report on yet.
        </p>
      ) : (
        <div className="mt-3 max-w-3xl overflow-x-auto rounded-2xl border border-white/10 bg-white/5 px-4 py-2">
          <table className="w-full min-w-[36rem] text-sm">
            <thead>
              <tr className="text-xs text-neutral-400">
                <th scope="col" className="py-2 text-left font-normal">Post</th>
                <th scope="col" className={`${num} font-normal`}>Visitors</th>
                <th scope="col" className={`${num} font-normal`}>Opened a record</th>
                <th scope="col" className={`${num} font-normal`}>Added to bundle</th>
                <th scope="col" className={`${num} font-normal`}>Asked to buy</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((row) => {
                const open = openId === row.post.id;
                const date = new Date(row.post.created_at).toLocaleDateString();
                return (
                  <Fragment key={row.post.id}>
                    <tr className="border-t border-white/10 text-neutral-200">
                      <th scope="row" className="py-2 text-left font-normal">
                        {date}
                        {row.byDate ? "*" : ""}{" "}
                        <span className="text-neutral-500">
                          {row.post.kind === "full" ? "Full catalog" : "Weekly"}
                        </span>
                        {row.records.length > 0 ? (
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-label={`${open ? "Hide" : "Show"} the records opened from the ${date} post`}
                            onClick={() => setOpenId(open ? null : row.post.id)}
                            className="ml-3 text-xs text-neutral-400 underline underline-offset-2 transition hover:text-white"
                          >
                            {open ? "Hide records" : "Show records"}
                          </button>
                        ) : null}
                      </th>
                      <td className={num}>{row.visitors}</td>
                      <td className={num}>{row.opened}</td>
                      <td className={num}>{row.added}</td>
                      <td className={`${num} ${row.asked ? "text-green-400" : ""}`}>
                        {row.asked}
                      </td>
                    </tr>
                    {open ? (
                      <tr>
                        <td colSpan={5} className="pb-3">
                          <ul className="space-y-1 text-neutral-300">
                            {row.records.map((r) => {
                              const record = byId.get(r.recordId);
                              return (
                                <li key={r.recordId} className="flex justify-between gap-4">
                                  <span className="min-w-0">
                                    {record ? itemName(record.artist, record.title) : `Record ${r.recordId} (deleted)`}
                                    <span className="text-neutral-500">
                                      {record?.sold ? " · now sold" : ""}
                                      {r.inPost ? "" : " · not in the post"}
                                    </span>
                                  </span>
                                  <span className="shrink-0 tabular-nums text-neutral-400">
                                    {[
                                      `${r.visitors} ${r.visitors === 1 ? "person" : "people"}`,
                                      r.added ? `${r.added} added to bundle` : "",
                                      r.asked ? `${r.asked} asked to buy` : "",
                                    ]
                                      .filter(Boolean)
                                      .join(" · ")}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 max-w-3xl text-xs text-neutral-500">
        {anyByDate
          ? "* Copied before posts had their own link tags, so its visitors are matched by date and are a rough count. "
          : ""}
        {report.other > 0
          ? `${report.other} more came from Reddit but not from a post listed here. `
          : ""}
        Your own visits count too, until you open{" "}
        <a
          href={DONT_COUNT_URL}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 transition hover:text-white"
        >
          Don&rsquo;t count this browser
        </a>{" "}
        once in each browser you use.
      </p>
    </section>
  );
}
