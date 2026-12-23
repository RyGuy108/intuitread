import Link from "next/link";

import { shortAuthors } from "@/lib/format";
import { MathText } from "./math-text";

/** A paper's title in a list: to the copy in the library when there is one, or else to its record. */
export function RecordTitle({ title, paperId, url }: { title: string; paperId?: string | null; url?: string | null }) {
  return (
    <span className="recordTitle">
      {paperId ? (
        <Link href={`/papers/${paperId}`}>
          <MathText text={title} />
        </Link>
      ) : url ? (
        <a href={url} target="_blank" rel="noreferrer" title="Open the paper's record">
          <MathText text={title} />
        </a>
      ) : (
        <MathText text={title} />
      )}
    </span>
  );
}

/** Who wrote it, when and where, set the way a reference list sets it. */
export function Byline({
  authors,
  year,
  venue,
  children,
}: {
  authors: string[];
  year: number | null;
  venue?: string | null;
  /** Facts that follow the venue, each in its own span. */
  children?: React.ReactNode;
}) {
  return (
    <span className="recordByline">
      <span>
        {shortAuthors(authors)}
        {year ? ` (${year})` : ""}
      </span>
      {venue && <cite>{venue}</cite>}
      {children}
    </span>
  );
}
