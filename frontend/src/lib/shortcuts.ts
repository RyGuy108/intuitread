/** The reader's keyboard shortcuts. The keys, the list that "?" opens and the hints on the buttons all come from here. */
const GROUPS = [
  {
    title: "Selected text",
    keys: [
      ["explain", "E", "Explain it"],
      ["highlight", "H", "Highlight it in yellow"],
      ["note", "A", "Highlight it and add a note. With nothing selected, start a margin note"],
      ["citeText", "Shift+C", "Copy or cite it"],
      ["keepText", "Shift+N", "Add it to your notebook"],
    ],
  },
  {
    title: "Reading",
    keys: [
      ["select", "V", "Select text"],
      ["snip", "S", "Snip an equation, figure or table"],
      ["next", "J", "Next page"],
      ["previous", "K", "Previous page"],
      ["find", "F", "Find a word, or the paper’s exact sentences"],
      ["cite", "C", "Cite this paper"],
    ],
  },
  {
    title: "Show or hide",
    keys: [
      ["outline", "O", "Outline and pages"],
      ["figures", "G", "Figures and tables"],
      ["margin", "M", "Margin notes"],
      ["notebook", "N", "Notebook"],
      ["panel", "]", "Side panel"],
      ["shortcuts", "?", "This list"],
    ],
  },
] as const;

export type ShortcutId = (typeof GROUPS)[number]["keys"][number][0];

export interface ShortcutGroup {
  title: string;
  /** The keys to press together, and what they do. */
  keys: Array<{ keys: string[]; label: string }>;
}

/** Every shortcut of the reader, with those that are handled elsewhere: zoom, tabs and going back. */
export const shortcutGroups = (command: string): ShortcutGroup[] => [
  ...GROUPS.map(({ title, keys }) => ({ title, keys: keys.map(([, key, label]) => ({ keys: key.split("+"), label })) })),
  {
    title: "Everywhere",
    keys: [
      { keys: [command, "+"], label: "Zoom in" },
      { keys: [command, "−"], label: "Zoom out" },
      { keys: [command, "0"], label: "Fit the page to the window" },
      { keys: [command, "P"], label: "Switch to another paper or notebook" },
      { keys: [command, "Alt", "M"], label: "In a notebook: comment on the selected words, or open the comment you are at" },
      { keys: ["Shift", "F10"], label: "On a tab: show it on a side or alone, or separate a pair" },
      { keys: ["Alt", "←"], label: "Go back after following a citation" },
      { keys: ["Esc"], label: "Close what is open" },
    ],
  },
];

const KEYS = new Map<string, ShortcutId>(GROUPS.flatMap(({ keys }) => keys.map(([id, key]) => [key, id] as const)));
const NAMES = new Map<ShortcutId, string>([...KEYS].map(([key, id]) => [id, key]));

/** A button's hint with its key: "Cite this paper (C)". */
export const withKey = (hint: string, id: ShortcutId): string => `${hint} (${NAMES.get(id)})`;

/** Whether the keys belong to something that is typed in, or to a popup with keys of its own. */
export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof Element && !!target.closest("input, textarea, select, [contenteditable], math-field, [role=dialog]");

/** What a key press asks for. With Ctrl or ⌘ it is the browser's, and with Alt a letter is another one. */
export function shortcutOf(event: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "repeat" | "target">): ShortcutId | null {
  if (event.ctrlKey || event.metaKey || isTyping(event.target)) return null;
  if (event.target instanceof Element && event.target.closest("[role=menu]")) return null;
  const letter = /^[a-z]$/i.test(event.key);
  if (letter && event.altKey) return null;
  // Caps Lock doesn't count as Shift, and "?" needs Shift on most keyboards but not on all.
  const id = KEYS.get(letter ? `${event.shiftKey ? "Shift+" : ""}${event.key.toUpperCase()}` : event.key) ?? null;
  // Held down, only turning pages goes on.
  return event.repeat && id !== "next" && id !== "previous" ? null : id;
}
