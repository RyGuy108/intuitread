"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Close } from "./icons";

/** A popup over the page. Escape, the cross and a click beside it close it, and focus goes back to
 * the button that opened it. */
export function Dialog({
  title,
  className = "",
  onClose,
  children,
}: {
  title: string;
  className?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));

  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [opener]);

  return (
    <div
      className="modalBackdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={box}
        className={`detailsDialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        onKeyDown={(event) => {
          // The list behind has keys of its own, such as Delete for the selected papers.
          event.stopPropagation();
          if (event.key === "Escape") onClose();
        }}
      >
        <div className="equationHead">
          <h2 id={id}>{title}</h2>
          <button type="button" className="iconButton small" onClick={onClose} aria-label="Close">
            <Close />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
