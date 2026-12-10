"use client";

import { useState } from "react";
import type { DbRecord, ShopMessage, ShopMessageStatus } from "@/lib/supabase";
import { bodyText, messageSummary, replyGreeting } from "@/lib/admin/messages";
import { MANUAL_REASON, type SenderRule } from "@/lib/admin/junk";
import type { PhotoAttachment } from "@/lib/admin/attachments";
import { useAdmin } from "../_shell/admin-provider";
import { PhotoPicker } from "../_shell/photo-picker";
import { Pill } from "../_shell/primitives";
import { buttonClass, inputClass, primaryButtonClass, timeAgo } from "../_shell/ui";

// Mail on the Sell page: the status writes, and the thread display and
// reply box every sale's card shares.

// Mark mail read, archive it, or call a sender junk (each with an Undo
// that puts every message back as it was).
export function useMail() {
  const {
    supabase,
    setMessages,
    setClosedMessages,
    setJunkMessages,
    restoreMessages,
    pushToast,
  } = useAdmin();

  async function setStatus(mail: ShopMessage[], status: ShopMessageStatus) {
    if (mail.length === 0) return true;
    const { error } = await supabase
      .from("shop_messages")
      .update({ status, updated_at: new Date().toISOString() })
      .in(
        "id",
        mail.map((m) => m.id)
      );
    if (error) {
      pushToast("error", `Couldn't update the message: ${error.message}`);
      return false;
    }
    const ids = new Set(mail.map((m) => m.id));
    if (status === "archived") {
      setMessages((prev) => prev.filter((m) => !ids.has(m.id)));
      setClosedMessages((prev) => [
        ...mail.map((m) => ({ ...m, status })),
        ...prev.filter((m) => !ids.has(m.id)),
      ]);
    } else {
      setMessages((prev) => prev.map((m) => (ids.has(m.id) ? { ...m, status } : m)));
    }
    return true;
  }

  const markRead = (mail: ShopMessage[]) =>
    setStatus(
      mail.filter((m) => m.direction === "in" && m.status === "new"),
      "read"
    );

  async function archive(mail: ShopMessage[], who: string) {
    const inbound = mail.filter((m) => m.direction === "in");
    if (!(await setStatus(inbound, "archived"))) return;
    pushToast(
      "info",
      `${inbound.length === 1 ? "Message" : `${inbound.length} messages`} from ${who} archived.`,
      { label: "Undo", onClick: () => void restoreMessages(inbound) }
    );
  }

  // The admin's call on an address, for the inbound filter: block, allow,
  // or (null) no call at all. Returns the error message, if any.
  async function setSenderRule(email: string, rule: SenderRule | null) {
    const { error } = rule
      ? await supabase.from("shop_sender_rules").upsert({ email, rule })
      : await supabase.from("shop_sender_rules").delete().eq("email", email);
    return error?.message ?? null;
  }

  // Out of Junk and back on the Sell page, each message with the
  // status it's handed in with; `rule` is what the sender's rule becomes.
  async function unjunk(mail: ShopMessage[], email: string, rule: SenderRule | null) {
    const now = new Date().toISOString();
    const statuses = [...new Set(mail.map((m) => m.status))];
    const results = await Promise.all(
      statuses.map((status) =>
        supabase
          .from("shop_messages")
          .update({ status, junk_reason: null, updated_at: now })
          .in(
            "id",
            mail.filter((m) => m.status === status).map((m) => m.id)
          )
      )
    );
    const failed = results.find((r) => r.error)?.error;
    if (failed) {
      pushToast("error", `Couldn't move the mail back: ${failed.message}`);
      return false;
    }
    const ids = new Set(mail.map((m) => m.id));
    setJunkMessages((prev) => prev.filter((m) => !ids.has(m.id)));
    setMessages((prev) =>
      [...prev.filter((m) => !ids.has(m.id)), ...mail.map((m) => ({ ...m, junk_reason: null }))].sort(
        (a, b) => b.received_at.localeCompare(a.received_at)
      )
    );
    const ruleError = await setSenderRule(email, rule);
    if (ruleError) pushToast("error", `Couldn't update the sender's rule: ${ruleError}`);
    return true;
  }

  // Junk: this sender's mail leaves the Sell page for the Junk view, and
  // whatever they send next is filed there on arrival.
  async function junk(mail: ShopMessage[], email: string, who: string) {
    const inbound = mail.filter((m) => m.direction === "in");
    if (inbound.length === 0) return;
    const now = new Date().toISOString();
    const { error } = await supabase
      .from("shop_messages")
      .update({ status: "junk", junk_reason: MANUAL_REASON, updated_at: now })
      .in(
        "id",
        inbound.map((m) => m.id)
      );
    if (error) {
      pushToast("error", `Couldn't move the mail to Junk: ${error.message}`);
      return;
    }
    const ids = new Set(inbound.map((m) => m.id));
    setMessages((prev) => prev.filter((m) => !ids.has(m.id)));
    setJunkMessages((prev) =>
      [
        ...inbound.map((m) => ({ ...m, status: "junk" as const, junk_reason: MANUAL_REASON })),
        ...prev.filter((m) => !ids.has(m.id)),
      ].sort((a, b) => b.received_at.localeCompare(a.received_at))
    );
    const ruleError = await setSenderRule(email, "block");
    if (ruleError) {
      pushToast("error", `Moved to Junk, but couldn't block ${email}: ${ruleError}`);
      return;
    }
    pushToast(
      "info",
      `Mail from ${who} moved to Junk. More from ${email}, or with the same subject from someone new, will go there too.`,
      { label: "Undo", onClick: () => void unjunk(inbound, email, null) }
    );
  }

  // Not junk: everything listed from this sender goes back on the Sell
  // page as new, and the filter leaves the address alone.
  async function notJunk(mail: ShopMessage[], email: string) {
    return unjunk(
      mail.map((m) => ({ ...m, status: "new" as const })),
      email,
      "allow"
    );
  }

  return { setStatus, markRead, archive, junk, notJunk };
}

const SHOWN = 3;

// A conversation, oldest first: who wrote, when, and the gist — click a
// message for all of it. Long threads start at the last few.
export function Thread({ messages, buyer }: { messages: ShopMessage[]; buyer: string }) {
  const [all, setAll] = useState(false);
  const [openIds, setOpenIds] = useState<Set<number>>(new Set());
  if (messages.length === 0) return null;
  const hidden = all ? 0 : Math.max(0, messages.length - SHOWN);
  const shown = messages.slice(hidden);
  const toggle = (id: number) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <div className="mt-3 space-y-2">
      {hidden > 0 ? (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="text-xs text-neutral-400 underline underline-offset-2 hover:text-white"
        >
          Show {hidden} earlier message{hidden === 1 ? "" : "s"}
        </button>
      ) : null}
      {shown.map((m) => {
        const mine = m.direction === "out";
        const open = openIds.has(m.id);
        const summary = messageSummary(m) || "(empty message)";
        return (
          <div
            key={m.id}
            className={`min-w-0 border-l-2 pl-3 text-sm [overflow-wrap:anywhere] ${
              mine ? "border-white/15" : m.status === "new" ? "border-amber-400" : "border-sky-400/50"
            }`}
          >
            <p className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
              <span className={mine ? "text-neutral-400" : "text-sky-300"}>
                {mine ? "You" : m.from_name || buyer || m.from_email}
              </span>
              <span>{timeAgo(m.received_at)}</span>
              {!mine && m.status === "new" ? <Pill tone="amber">new</Pill> : null}
              {m.subject?.trim() ? (
                <span className="min-w-0 truncate" title={m.subject}>
                  {m.subject}
                </span>
              ) : null}
            </p>
            <button
              type="button"
              onClick={() => toggle(m.id)}
              aria-expanded={open}
              title={open ? "Show less" : "Show the whole message"}
              className="mt-0.5 block w-full text-left text-neutral-300 transition hover:text-white"
            >
              {open ? (
                <span className="block max-h-96 overflow-auto whitespace-pre-wrap break-words">
                  {bodyText(m) || "(empty message)"}
                </span>
              ) : (
                summary
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}

// The reply box under a conversation: a draft as orders@, with photos of
// the records in play when there are any.
export function ReplyBox({
  to,
  name,
  records,
  onSend,
  onCancel,
}: {
  to: string;
  name: string | null | undefined;
  records: DbRecord[];
  // Resolves true once the mail went, so the box can close.
  onSend: (text: string, photos: PhotoAttachment[]) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(() => replyGreeting(name));
  const [photos, setPhotos] = useState<PhotoAttachment[]>([]);
  const [busy, setBusy] = useState(false);

  async function send() {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      await onSend(text, photos);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3">
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={5}
        autoFocus
        placeholder="Reply as orders@curiouserrecords.com…"
        aria-label={`Reply to ${name || to}`}
        className={`w-full ${inputClass}`}
      />
      {records.length > 0 ? (
        <PhotoPicker records={records} selected={photos} onChange={setPhotos} />
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className={primaryButtonClass}
          disabled={!draft.trim() || busy}
          onClick={send}
        >
          {busy ? "Sending…" : `Send to ${to}`}
        </button>
        <button type="button" className={buttonClass} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export const photoNote = (photos: PhotoAttachment[]) =>
  photos.length ? ` with ${photos.length} photo${photos.length === 1 ? "" : "s"}` : "";
