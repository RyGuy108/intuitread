"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { More } from "./icons";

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
  /** Shows a check at the end of the row (for pick-one menus). */
  checked?: boolean;
  /** What can be done with the thing itself, behind three dots at the end of its row. */
  actions?: MenuItem[];
}

/** What a menu lists. A heading names the items after it. */
export type MenuEntry = MenuItem | "divider" | { heading: string };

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
  items: MenuEntry[];
  align?: "start" | "end";
  title?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState<RowMenu | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (root.current?.contains(event.target as Node)) return;
      setOpen(false);
      setMore(null);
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

  function close() {
    setOpen(false);
    setMore(null);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.defaultPrevented) return; // the menu of one row has used it
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      root.current?.querySelector<HTMLButtonElement>(":scope > button")?.focus();
      return;
    }
    moveFocus(event, list.current);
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
        onClick={() => (open ? close() : setOpen(true))}
      >
        {button ?? label}
      </button>
      {open && (
        <div className={`menuList align-${align}`} role="menu" id={id} ref={list}>
          <Items items={items} onChosen={close} onMore={setMore} />
        </div>
      )}
      {more && <MenuAt at={more.at} label={more.label} items={more.items} onChosen={close} onClose={() => setMore(null)} />}
    </div>
  );
}

/** The menu of one row, and where it opens. */
interface RowMenu {
  at: { x: number; y: number };
  label: string;
  items: MenuItem[];
}

/** The arrow keys go from item to item, and around at the ends. */
function moveFocus(event: React.KeyboardEvent, list: HTMLElement | null) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const buttons = [...(list?.querySelectorAll<HTMLButtonElement>(".menuItem:not(:disabled)") ?? [])];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === "ArrowDown" ? index + 1 : index - 1;
  buttons[(next + buttons.length) % buttons.length]?.focus();
}

function Items({ items, onChosen, onMore }: { items: MenuEntry[]; onChosen: () => void; onMore?: (more: RowMenu) => void }) {
  // Where some have an icon, the others leave room for one, so that all labels start at the same place.
  const icons = items.some((item) => item !== "divider" && "icon" in item && item.icon);
  return (
    <>
      {items.map((item, index) => {
        if (item === "divider") return <div key={`d${index}`} className="menuSeparator" role="separator" />;
        if ("heading" in item)
          return (
            <div key={`h${index}`} className="menuHeading" role="presentation">
              {item.heading}
            </div>
          );
        const row = (
          <button
            key={item.key ?? item.label}
            type="button"
            role={item.checked === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={item.checked}
            className={`menuItem ${item.danger ? "danger" : ""}`}
            disabled={item.disabled}
            onClick={() => {
              onChosen();
              item.onSelect();
            }}
          >
            {icons && <span className="menuIcon">{item.icon}</span>}
            <span className="menuText">
              <span title={item.label}>{item.label}</span>
              {item.hint && <span className="menuHint">{item.hint}</span>}
            </span>
            {item.checked !== undefined && (
              <span className="menuCheck" aria-hidden>
                {item.checked ? "✓" : ""}
              </span>
            )}
          </button>
        );
        if (!item.actions) return row;
        const { actions, label } = item;
        return (
          <div key={item.key ?? label} className="menuRow" role="presentation">
            {row}
            <button
              type="button"
              className="iconButton small"
              aria-haspopup="menu"
              aria-label={`Edit or delete ${label}`}
              title="More"
              onClick={({ currentTarget }) => {
                const { right, bottom } = currentTarget.getBoundingClientRect();
                onMore?.({ at: { x: right - 24, y: bottom + 2 }, label, items: actions });
              }}
            >
              <More />
            </button>
          </div>
        );
      })}
    </>
  );
}

/** The same list for a right click: where the pointer is, or as near as the window lets it. */
export function MenuAt({
  at,
  label,
  items,
  onChosen,
  onClose,
}: {
  at: { x: number; y: number };
  label: string;
  items: MenuEntry[];
  /** Instead of only closing this one. */
  onChosen?: () => void;
  onClose: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => {
    const element = list.current!;
    const margin = 8;
    const { width, height } = element.getBoundingClientRect();
    element.style.left = `${Math.max(margin, Math.min(at.x, window.innerWidth - margin - width))}px`;
    element.style.top = `${Math.max(margin, Math.min(at.y, window.innerHeight - margin - height))}px`;
  }, [at]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const element = list.current!;
    const onDown = (event: PointerEvent) => !element.contains(event.target as Node) && close.current();
    window.addEventListener("pointerdown", onDown);
    element.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => {
      window.removeEventListener("pointerdown", onDown);
      // Back to where the keyboard was, unless it has gone elsewhere by itself.
      if (!document.activeElement || document.activeElement === document.body || element.contains(document.activeElement)) before?.focus();
    };
  }, []);
  return (
    <div
      ref={list}
      className="menuList atPoint"
      role="menu"
      aria-label={label}
      onKeyDown={(event) => {
        moveFocus(event, list.current);
        if (event.key !== "Escape" && event.key !== "Tab") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <Items items={items} onChosen={onChosen ?? onClose} />
    </div>
  );
}
