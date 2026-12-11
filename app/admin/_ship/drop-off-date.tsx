"use client";

import { useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dropOffAt, localDay, validDropOffDay } from "@/lib/admin/drop-off-date";
import { markDroppedOff } from "@/lib/admin/shipments-db";
import { inputClass, smallButtonClass } from "../_shell/ui";

// The day a box was dropped off, shown as text that can be clicked to
// change it — for a box that left the day before it was marked, or was
// marked on the wrong day. Saving restamps the box; nothing else about it
// changes.
export function DropOffDate({
  supabase,
  boxId,
  sentAt,
  className,
  children,
  disabled,
  onSaved,
  onError,
}: {
  supabase: SupabaseClient;
  boxId: number;
  sentAt: string;
  className?: string; // how the date looks while it isn't being edited
  children: React.ReactNode; // the date as the page words it
  disabled?: boolean;
  onSaved: (sentAt: string) => void;
  onError: (message: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null); // null = not editing
  const [saving, setSaving] = useState(false);
  const current = localDay(sentAt);

  if (draft === null) {
    return (
      <button
        type="button"
        onClick={() => setDraft(current)}
        disabled={disabled}
        title="Change the day this box was dropped off"
        aria-label={`Change the drop-off day for Box #${boxId}`}
        className={`${className ?? ""} underline decoration-dotted underline-offset-2 transition hover:text-white disabled:no-underline disabled:hover:text-inherit`}
      >
        {children}
      </button>
    );
  }

  const ok = validDropOffDay(draft);

  async function save() {
    if (draft === null || !ok || saving) return;
    if (draft === current) {
      setDraft(null);
      return;
    }
    setSaving(true);
    try {
      onSaved(await markDroppedOff(supabase, [boxId], dropOffAt(draft)));
      setDraft(null);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Couldn't change the drop-off day");
    } finally {
      setSaving(false);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <input
        type="date"
        value={draft}
        max={localDay()}
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void save();
          if (e.key === "Escape") setDraft(null);
        }}
        aria-label={`Day Box #${boxId} was dropped off`}
        className={`${inputClass} px-2 py-1 text-xs [color-scheme:dark]`}
      />
      <button type="button" onClick={save} disabled={!ok || saving} className={smallButtonClass}>
        {saving ? "Saving…" : "Save"}
      </button>
      <button
        type="button"
        onClick={() => setDraft(null)}
        disabled={saving}
        className={smallButtonClass}
      >
        Cancel
      </button>
    </span>
  );
}
