"use client";

import { useState } from "react";

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** When a paper was added, in the reader's own time zone. */
export function AddedAt({ at }: { at: string }) {
  const added = new Date(at);
  return (
    <time dateTime={at}>
      <span>{DATE.format(added)}</span> <span className="addedTime">{TIME.format(added)}</span>
    </time>
  );
}

/** One line on why a paper was saved. Stays open, with the reason, if it can't be saved. */
export function WhySavedForm({
  label,
  placeholder = "For example, baseline to compare against in section 3",
  initial = "",
  cancelLabel = "Cancel",
  autoFocus = false,
  onSave,
  onClose,
}: {
  label: string;
  placeholder?: string;
  initial?: string;
  cancelLabel?: string;
  autoFocus?: boolean;
  onSave: (note: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [note, setNote] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await onSave(note.trim());
      onClose();
    } catch (caught) {
      setError((caught as Error).message);
      setSaving(false);
    }
  }

  return (
    <form
      className="whySavedForm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving) void save();
      }}
      onKeyDown={(event) => {
        // The list behind has keys of its own, such as Delete for the selected papers.
        event.stopPropagation();
        if (event.key === "Escape") onClose();
      }}
    >
      <input
        aria-label={label}
        autoFocus={autoFocus}
        value={note}
        maxLength={500}
        placeholder={placeholder}
        onChange={(event) => setNote(event.target.value)}
      />
      <button type="submit" className="button small primary" disabled={saving || note.trim() === initial.trim()}>
        Save
      </button>
      <button type="button" className="button small" onClick={onClose}>
        {cancelLabel}
      </button>
      {error && (
        <span className="error" role="alert">
          Not saved: {error}
        </span>
      )}
    </form>
  );
}
