import type { Citation } from "@/lib/api";
import { pageLabel, shownQuote } from "@/lib/quotes";

/** The paper's own sentences behind a statement; each goes to its place in the paper. */
export function Citations({
  citations,
  onJump,
}: {
  citations: Citation[];
  onJump: (page: number, quote?: string, pageEnd?: number | null) => void;
}) {
  if (!citations.length) return null;
  return (
    <ul className="citations" aria-label="Sources in the paper">
      {citations.map((citation, index) => (
        <li key={index}>
          <button
            onClick={() => onJump(citation.page_number, citation.quote, citation.page_end)}
            title="Go to this sentence in the paper"
          >
            <q>{shownQuote(citation.quote)}</q>
            <span className="pageRef">{pageLabel(citation)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
