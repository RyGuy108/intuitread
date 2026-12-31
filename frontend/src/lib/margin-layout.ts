/** Where the notes beside a page go: close to their spots, on their own page, and never over each other. */

export interface MarginItem {
  id: string;
  /** Its spot, from the top of the margin. */
  y: number;
  height: number;
  /** How high it is now, while it is being written in. */
  now?: number;
  /** A new note, which has no place among the others yet. */
  fresh?: boolean;
}

export interface MarginRoom {
  /** Where the first note can start, under the heading. */
  top: number;
  /** Where the last one has to end. */
  bottom: number;
  gap: number;
  /** The height of the button that stands for several notes. */
  stack: number;
}

export interface MarginPlan {
  /** Where each note goes. Those in a closed stack are left out. */
  tops: Map<string, number>;
  /** Notes that share one button, the first of them under its spot. */
  stacks: Array<{ ids: string[]; top: number; open: boolean }>;
  /** Where the last one ends, which can be under the page while a stack is open or a note is written. */
  bottom: number;
}

interface Group {
  notes: MarginItem[];
  height: number;
}

/** Spots this close (px) are the same place to a reader, so their notes go into a stack together. */
const SAME_SPOT = 12;

const first = (group: Group) => group.notes[0].y;
const last = (group: Group) => group.notes[group.notes.length - 1].y;

/** Each at its spot or under the one before it, and all moved up as far as the end of the page asks. */
function place(groups: Group[], { top, bottom, gap }: MarginRoom): number[] {
  const tops: number[] = [];
  let floor = top;
  for (const group of groups) {
    tops.push(Math.max(first(group), floor));
    floor = tops[tops.length - 1] + group.height + gap;
  }
  let ceiling = bottom;
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    tops[i] = Math.min(tops[i], ceiling - groups[i].height);
    ceiling = tops[i] - gap;
  }
  return tops;
}

/** The groups that push each other, as ranges. */
function crowds(groups: Group[], tops: number[], gap: number): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (let i = 0; i < groups.length; i += 1) {
    const touches = i > 0 && tops[i] - (tops[i - 1] + groups[i - 1].height) <= gap + 0.5;
    if (touches) found[found.length - 1][1] = i;
    else found.push([i, i]);
  }
  return found;
}

/** The notes as they stand when none is open: where there are too many, the closest go into a stack. */
function atRest(items: MarginItem[], room: MarginRoom): Array<Group & { top: number }> {
  let groups = [...items].sort((a, b) => a.y - b.y).map((item): Group => ({ notes: [item], height: item.height }));
  // A note further than this from its spot no longer says what it is about.
  const far = (room.bottom - room.top) / 2;
  for (;;) {
    const tops = place(groups, room);
    const crowd = crowds(groups, tops, room.gap).find(([from, to]) => {
      if (from === to) return false;
      for (let i = from; i <= to; i += 1) if (tops[i] < room.top - 0.01 || Math.abs(tops[i] - first(groups[i])) > far) return true;
      return false;
    });
    if (!crowd) return groups.map((group, i) => ({ ...group, top: Math.max(tops[i], room.top) }));
    const [from, to] = crowd;
    const apart = (i: number) => first(groups[i + 1]) - last(groups[i]);
    let closest = Infinity;
    for (let i = from; i < to; i += 1) closest = Math.min(closest, apart(i));
    const next: Group[] = [];
    groups.forEach((group, i) => {
      const joins = i > from && i <= to && apart(i - 1) <= closest + SAME_SPOT;
      if (joins) next.push({ notes: [...next.pop()!.notes, ...group.notes], height: room.stack });
      else next.push(group);
    });
    groups = next;
  }
}

/**
 * `open`: notes whose stack is to be open. An open stack, a note that is being written in and a new
 * one only push what is under them further down. What is above stays, so nothing jumps away from the
 * pointer.
 */
export function layMargin(items: MarginItem[], room: MarginRoom, open: ReadonlySet<string> = new Set()): MarginPlan {
  const resting = atRest(items.filter((item) => !item.fresh), room);
  const fresh = items.filter((item) => item.fresh).map((item) => ({ notes: [item], height: item.height, top: Math.max(item.y, room.top) }));
  const plan: MarginPlan = { tops: new Map(), stacks: [], bottom: room.top };
  let floor = room.top;
  for (const group of [...resting, ...fresh].sort((a, b) => a.top - b.top)) {
    let at = Math.max(group.top, floor);
    const stacked = group.notes.length > 1;
    const isOpen = stacked && group.notes.some((note) => open.has(note.id));
    if (stacked) {
      plan.stacks.push({ ids: group.notes.map((note) => note.id), top: at, open: isOpen });
      at += room.stack + room.gap;
    }
    if (!stacked || isOpen) {
      for (const note of group.notes) {
        plan.tops.set(note.id, at);
        at += (note.now ?? note.height) + room.gap;
      }
    }
    floor = at;
    plan.bottom = at - room.gap;
  }
  return plan;
}
