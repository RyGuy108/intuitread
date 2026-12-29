"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface MenuItem {
  /** Tells items with the same label apart; defaults to the label. */
  key?: string;
  label: string;
  /** A second line under the label. */
  hint?: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Shows a check before the label (for pick-one menus). */
  checked?: boolean;
}

/**
 * A button that opens a small list of actions. Closes on Escape, on a click outside, and after an
 * item is chosen. Arrow keys move between items.
 */
export function Menu({
  label,
  button,
  buttonClassName = "button",
  items,
  align = "start",
  title,
  disabled,
}: {
  /** The accessible name of the button. */
  label: string;
  /** What the button shows; defaults to the label. */
  button?: ReactNode;
  buttonClassName?: string;
  items: Array<MenuItem | "divider">;
  align?: "start" | "end";
  title?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  // Keep the list on screen: it opens upward when there is more room above the button than below,
  // scrolls when neither side fits it, and shifts sideways from the window's edge.
  useLayoutEffect(() => {
    // Measuring makes the browser lay out the page there and then, so only an open menu does.
    if (!open) return;
    const element = list.current;
    const anchor = root.current?.getBoundingClientRect();
    if (!element || !anchor) return;
    const margin = 8;
    const box = element.getBoundingClientRect();
    if (box.bottom > window.innerHeight - margin && box.top >= anchor.bottom) {
      const below = window.innerHeight - anchor.bottom;
      const upward = anchor.top > below;
      element.classList.toggle("opensUp", upward);
      const room = (upward ? anchor.top : below) - margin - 4;
      if (box.height > room) {
        element.style.maxHeight = `${Math.max(120, room)}px`;
        element.style.overflowY = "auto";
      }
    }
    const shift = box.left < margin ? margin - box.left : Math.min(0, window.innerWidth - margin - box.right);
    if (shift) element.style.transform = `translateX(${shift}px)`;
  }, [open]);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation();
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>(":scope > button")?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    buttons[(next + buttons.length) % buttons.length]?.focus();
  }

  return (
    <div className="menuRoot" ref={root} onKeyDown={onKeyDown}>
      <button
        type="button"
        className={buttonClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={button ? label : undefined}
        title={title}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        {button ?? label}
      </button>
      {open && (
        <div className={`menuList align-${align}`} role="menu" id={id} ref={list}>
          {items.map((item, index) =>
            item === "divider" ? (
              <div key={`d${index}`} className="menuSeparator" role="separator" />
            ) : (
              <button
                key={item.key ?? item.label}
                type="button"
                role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={item.checked}
                className={`menuItem ${item.danger ? "danger" : ""}`}
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.checked !== undefined && (
                  <span className="menuCheck" aria-hidden>
                    {item.checked ? "✓" : ""}
                  </span>
                )}
                {item.icon}
                <span className="menuText">
                  <span>{item.label}</span>
                  {item.hint && <span className="menuHint">{item.hint}</span>}
                </span>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
