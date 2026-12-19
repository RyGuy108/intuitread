"use client";

import { useState } from "react";

/** A destructive button that asks "Sure?" in place instead of opening a browser dialog. */
export function ConfirmButton({
  label,
  question,
  confirmLabel = "Delete",
  onConfirm,
}: {
  label: string;
  question: string;
  confirmLabel?: string;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button className="textButton danger" onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <span className="confirm" role="group" aria-label={question}>
      <span>{question}</span>
      <button
        className="button small danger"
        autoFocus
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button className="button small" onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  );
}

/** A one-line text field that saves on Enter and cancels on Escape. */
export function InlineInput({
  label,
  initial = "",
  placeholder,
  submitLabel = "Save",
  onSubmit,
  onCancel,
}: {
  label: string;
  initial?: string;
  placeholder?: string;
  submitLabel?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="inlineInput"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim()) onSubmit(value.trim());
      }}
    >
      <input
        aria-label={label}
        autoFocus
        value={value}
        placeholder={placeholder}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
      />
      <button className="button small primary" type="submit" disabled={!value.trim()}>
        {submitLabel}
      </button>
      <button className="button small" type="button" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}
