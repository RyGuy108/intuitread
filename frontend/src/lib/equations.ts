import type { Box } from "./geometry";
import { offsetX, type TextLine } from "./references";
import { mathScore } from "./structure";

/**
 * Find a paper's numbered equations, so "Eq. (5)" can show the equation it means.
 *
 * A display equation comes out of a PDF in pieces: fractions, sums and limits are each their own
 * line of text. Its number is the reliable part, set alone at the right edge of the column. So
 * each equation is found from its number, then grown up and down over the pieces of mathematics
 * around it until it meets a line of the paper's prose or the space of another equation.
 */

export interface NumberedEquation {
  /** The number as printed, without its brackets: "5", "2.1", "A.3", "3b". */
  number: string;
  /** Counted from 1. */
  page: number;
  /** The equation with its number, across the column. PDF units from the top-left corner. */
  box: Box;
  /** Where its number is printed, unless it shares its row with other equations. */
  numberBox: Box | null;
  /**
   * The lines right after it that say what its symbols mean ("where Q is the matrix of…"), when
   * the paper has them there. An equation without them is little use to a newcomer.
   */
  meaning: Box | null;
  /** Its text as the PDF has it. The order of the pieces is not always the reading order. */
  text: string;
}

interface Column {
  left: number;
  right: number;
}

const LABEL = /\(\s*((?:[A-Z]\.?)?\d{1,3}(?:\.\d{1,3})?[a-z]?)\s*\)$/;
const EXPLAINS = /^(?:where|here|with|in which)\b/i;
const RELATION = /[=<>\u2264\u2265\u2248\u221d]/;
const words = (text: string) => text.match(/\p{L}{3,}/gu)?.length ?? 0;
/** How far a label may sit from the column's edge. */
const EDGE = 6;
const PAD = 4;
/** Above and below there is hardly any space: the next line of text is close. */
const PAD_Y = 1;
/** An explanation is cut after this many lines: the start of it names the symbols. */
const MEANING_LINES = 4;

/** The columns prose is set in: right edges that many wide lines share, with their usual left edge. */
export function textColumns(pages: TextLine[][], pageWidth: number): Column[] {
  const wide = pages.flat().filter((line) => line.right - line.left > pageWidth * 0.25 && words(line.text) >= 4);
  const near = (a: number, b: number) => Math.abs(a - b) <= 3;
  const common = (values: number[]) => {
    const counts = new Map<number, number>();
    for (const value of values) counts.set(Math.round(value), (counts.get(Math.round(value)) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([value]) => value);
  };
  const columns: Column[] = [];
  for (const right of common(wide.map((line) => line.right))) {
    if (columns.some((column) => near(column.right, right))) continue;
    const lines = wide.filter((line) => near(line.right, right));
    if (lines.length < Math.max(4, wide.length * 0.08)) continue;
    columns.push({ left: common(lines.map((line) => line.left))[0], right });
  }
  return columns;
}

/** The lines side by side with a line, itself included. */
function rowOf(line: TextLine, lines: TextLine[]): TextLine[] {
  const middle = (line.top + line.bottom) / 2;
  return lines.filter((other) => Math.abs((other.top + other.bottom) / 2 - middle) < line.height * 0.4);
}

/** The equation number a line ends in, when it is set apart from what comes before it. */
function labelOf(line: TextLine, lines: TextLine[], columns: Column[]): { number: string; column: Column } | null {
  const match = LABEL.exec(line.text);
  if (!match) return null;
  const column = columns.find((each) => Math.abs(each.right - line.right) <= EDGE);
  if (!column) return null;
  if (match.index > 0) {
    // "…as in equation (5)" can end at the edge too, but with only a word space before it.
    const before = line.text.slice(0, match.index).trimEnd();
    const gap = offsetX(line, match.index) - offsetX(line, before.length);
    const row = rowOf(line, inside(lines, column))
      .map((each) => each.text)
      .join(" ");
    if (gap < line.height * 0.9 && (realWords(row) >= 3 || !(RELATION.test(row) || mathScore(row) > 0.1))) return null;
  }
  return { number: match[1], column };
}

const inside = (lines: TextLine[], column: Column) => lines.filter((line) => line.left < column.right && line.right > column.left - 4);

const FUNCTION_NAMES = /\b(?:arg|cos|cov|det|diag|exp|inf|lim|log|max|min|mod|sin|softmax|sup|tan|tanh|var)\b/gi;
/** Words of a sentence: not "log" or "max", nor initials such as the KL of a divergence. */
const realWords = (text: string) => text.replace(FUNCTION_NAMES, " ").match(/\p{L}\p{Ll}{2,}/gu)?.length ?? 0;

/**
 * The lines that are the paper's own sentences, as opposed to pieces of an equation. A sentence
 * with symbols in it comes out as several lines side by side, so each row is judged as a whole.
 */
function textLines(lines: TextLine[], column: Column): Set<TextLine> {
  const text = new Set<TextLine>();
  for (const line of lines) {
    const row = rowOf(line, lines);
    const whole = row.map((each) => each.text).join(" ");
    const left = Math.min(...row.map((each) => each.left));
    const start = row.find((each) => each.left === left)!;
    const count = realWords(whole);
    // The last line of a paragraph can be short, but it starts at the margin with a word.
    const atMargin = left - column.left < line.height * 2.2 && /^["“‘(]?(?:a\b|\p{L}\p{Ll})/u.test(start.text);
    const sentence = atMargin && (count >= 2 || EXPLAINS.test(start.text) || (count === 1 && mathScore(whole) < 0.05));
    // "qφ(z|x) as follows:" leads up to the equation.
    const leadsIn = left - column.left < line.height * 2.2 && count >= 1 && /:$/.test(whole);
    if (count >= 6 || sentence || leadsIn) text.add(line);
  }
  return text;
}

export function findNumberedEquations(pages: TextLine[][], pageWidths: number[]): NumberedEquation[] {
  const columns = textColumns(pages, pageWidths[0] ?? 612);
  const found: NumberedEquation[] = [];
  pages.forEach((lines, index) => {
    const labels = lines.flatMap((line) => {
      const label = labelOf(line, lines, columns);
      return label ? [{ line, ...label }] : [];
    });
    for (const { line: labelled, number, column } of labels) {
      const inColumn = inside(lines, column);
      // What stands beside the number is the equation, even "where z = …" set at the margin.
      const beside = rowOf(labelled, inColumn);
      const sentences = textLines(
        inColumn.filter((line) => !beside.includes(line)),
        column,
      );
      const text = [...sentences];
      const middle = (labelled.top + labelled.bottom) / 2;
      const isAbove = (line: TextLine) => (line.top + line.bottom) / 2 < middle;
      const others = labels.filter((other) => other.line !== labelled && other.column === column).map((other) => other.line);
      // Never past prose, and never past the middle of the way to the next number.
      const ceiling = Math.max(
        0,
        ...text.filter(isAbove).map((line) => line.bottom),
        ...others.filter(isAbove).map((line) => (line.bottom + labelled.top) / 2),
      );
      const floor = Math.min(
        Infinity,
        ...text.filter((line) => !isAbove(line)).map((line) => line.top),
        ...others.filter((line) => !isAbove(line)).map((line) => (line.top + labelled.bottom) / 2),
      );
      let { top, bottom } = labelled;
      const parts = new Set<TextLine>([labelled]);
      const pieces = inColumn.filter((line) => !sentences.has(line) && !others.includes(line));
      for (let grew = true; grew; ) {
        grew = false;
        for (const piece of pieces) {
          const center = (piece.top + piece.bottom) / 2;
          if (parts.has(piece) || center < ceiling || center > floor) continue;
          const reach = labelled.height * 0.9;
          if (piece.bottom < top - reach || piece.top > bottom + reach) continue;
          parts.add(piece);
          top = Math.min(top, piece.top);
          bottom = Math.max(bottom, piece.bottom);
          grew = true;
        }
      }
      if (parts.size === 1 && labelled.text.replace(LABEL, "").trim().length < 3) continue; // a number with nothing beside it
      const content = inColumn
        .filter((line) => parts.has(line))
        .map((line) => line.text)
        .join(" ");
      // A table heading such as "(F1)" is no equation; "(A1)" beside a relation is.
      if (/^[A-Z]\d/.test(number) && !RELATION.test(content)) continue;
      const box = {
        left: column.left - PAD,
        right: Math.max(column.right, labelled.right) + PAD,
        top: Math.max(top - PAD_Y, ceiling),
        bottom: Math.min(bottom + PAD_Y, floor),
      };
      const meaning = meaningAfter(inColumn, box, labelled.height, column);
      // Some papers set several equations side by side, "(1a)   (2a)   (3a)": show them together.
      const alongside = beside
        .filter((line) => line !== labelled && line.right < labelled.left)
        .flatMap((line) => LABEL.exec(line.text)?.slice(1, 2) ?? [])
        .filter((other) => /^\d/.test(other) && other !== number);
      const numberBox = alongside.length
        ? null
        : { left: offsetX(labelled, labelled.text.lastIndexOf("(")) - 1, right: box.right, top: labelled.top - 1, bottom: labelled.bottom + 1 };
      for (const each of [...alongside, number]) found.push({ number: each, page: index + 1, box, numberBox, meaning, text: content });
    }
  });
  return found;
}

function meaningAfter(lines: TextLine[], equation: Box, height: number, column: Column): Box | null {
  const after = lines.filter((line) => line.top >= equation.bottom - height * 0.6).sort((a, b) => a.top - b.top || a.left - b.left);
  const first = after.find((line) => line.left - column.left < height * 2.2 && words(line.text) >= 1);
  if (!first || !EXPLAINS.test(first.text) || first.top - equation.bottom > height * 2) return null;
  // "where" on a line of its own leads to another equation, and says nothing here.
  if (realWords(rowOf(first, lines).map((line) => line.text).join(" ")) < 2) return null;
  let bottom = first.bottom;
  let last = first;
  let count = 1;
  for (const line of after) {
    if (line.top <= last.top + height * 0.6) {
      // A piece of the same row: a tall symbol or a subscript.
      if (line.top >= first.top - height) bottom = Math.max(bottom, Math.min(line.bottom, last.bottom + height * 0.4));
      continue;
    }
    if (count >= MEANING_LINES || /[.:]$/.test(last.text) || line.top - bottom > height || line.left - column.left > height * 2.2) break;
    last = line;
    bottom = Math.max(bottom, line.bottom);
    count += 1;
  }
  return { left: equation.left, right: equation.right, top: Math.max(first.top - 2, equation.bottom), bottom: bottom + 2 };
}
