import Link from "next/link";

import { fetchPdfAhead } from "@/lib/ahead";
import type { PassageSource } from "@/lib/api";
import { shownQuote } from "@/lib/quotes";

import { MathText } from "./math-text";

const OWN: Partial<Record<PassageSource["kind"], string>> = {
  highlight: "Your highlight",
  note: "Your note",
  summary: "Your summary",
};

/** A passage in the paper's own words, or the reader's, that opens its paper there. */
export function SourceLink({
  source,
  href,
  newTab = false,
  children,
}: {
  source: PassageSource;
  href: string;
  newTab?: boolean;
  /** Which paper it is from, shown above it. */
  children?: React.ReactNode;
}) {
  const own = source.kind === "note" || source.kind === "summary";
  return (
    <Link
      className="passage"
      href={href}
      prefetch={false}
      target={newTab ? "_blank" : undefined}
      title={newTab ? "Opens the paper at this passage, in a new tab" : undefined}
      onMouseEnter={() => fetchPdfAhead(source.paper_id)}
      onFocus={() => fetchPdfAhead(source.paper_id)}
    >
      <span className="passagePage">{source.page_number ? `p. ${source.page_number}` : ""}</span>
      <span className="passageText">
        {children && <span className="passageLabel">{children}</span>}
        {OWN[source.kind] && <span className="passageLabel">{OWN[source.kind]}</span>}
        <span className={own ? "passageOwn" : "passageQuote"}>
          <MathText text={own ? source.quote : shownQuote(source.quote)} />
        </span>
        {source.note && <span className="passageNote">You noted: {source.note}</span>}
      </span>
    </Link>
  );
}
