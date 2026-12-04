"use client";

import { useState } from "react";
import type { ShopMessage } from "@/lib/supabase";
import { JUNK_DAYS } from "@/lib/admin/junk";
import { messageSummary } from "@/lib/admin/messages";
import { useAdmin } from "../_shell/admin-provider";
import { EmptyState } from "../_shell/primitives";
import { buttonClass, timeAgo } from "../_shell/ui";
import { useMail } from "./messages";

// Junk: mail to orders@ the filter kept out of Conversations, or that was
// sent here with the Junk button. Nothing is deleted and nothing here was
// copied to the admin's mailbox, so this is where a real message the
// filter got wrong is found. Shown as plain text; links are not clickable.
export function Junk() {
  const { junkMessages, pushToast } = useAdmin();
  const mail = useMail();
  const [busy, setBusy] = useState<string | null>(null);

  // "Not junk" is a call on the sender, so it takes all their mail here.
  async function restore(m: ShopMessage) {
    const theirs = junkMessages.filter((x) => x.from_email === m.from_email);
    setBusy(m.from_email);
    try {
      if (await mail.notJunk(theirs, m.from_email)) {
        pushToast(
          "success",
          `${theirs.length === 1 ? "Message" : `${theirs.length} messages`} from ${
            m.from_name || m.from_email
          } back under Conversations ✓ Mail from ${m.from_email} won't be filtered again.`
        );
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="junk-mail" className="mt-6 max-w-3xl">
      <h2 id="junk-mail" className="text-xl font-medium">
        Junk mail <span className="text-sm text-neutral-400">({junkMessages.length})</span>
      </h2>
      <p className="mt-1 text-sm text-neutral-400">
        Mail to orders@ from the last {JUNK_DAYS} days that looked like spam, a
        scam or a sales pitch. It stayed out of Conversations and wasn’t
        copied to your inbox. If one is real, Not junk moves it back and
        stops the filter checking that sender.
      </p>
      {junkMessages.length === 0 ? (
        <EmptyState>No junk in the last {JUNK_DAYS} days.</EmptyState>
      ) : (
        <ul className="mt-3 divide-y divide-white/10 rounded-2xl border border-white/10 bg-white/5">
          {junkMessages.map((m) => (
            <li key={m.id} className="px-4 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="break-all text-white">
                  {m.from_name ? `${m.from_name} · ${m.from_email}` : m.from_email}
                </span>
                <span className="ml-auto text-xs text-neutral-500">{timeAgo(m.received_at)}</span>
              </div>
              <p className="mt-1 text-neutral-300">
                {m.subject?.trim() || <span className="text-neutral-500">(no subject)</span>}
              </p>
              <p className="mt-1 break-words text-neutral-400">
                {messageSummary(m, 240) || "(empty message)"}
              </p>
              {m.junk_reason ? (
                <p className="mt-1 text-xs text-amber-300/80">Why: {m.junk_reason}</p>
              ) : null}
              <button
                type="button"
                className={`mt-2 ${buttonClass}`}
                disabled={busy !== null}
                onClick={() => restore(m)}
              >
                {busy === m.from_email ? "Moving…" : "Not junk"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
