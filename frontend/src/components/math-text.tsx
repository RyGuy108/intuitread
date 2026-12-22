import katex from "katex";
import { Fragment, useMemo } from "react";

import { splitMath } from "@/lib/math-text";

/** A title, term or abstract with its LaTeX formulas set as math. */
export function MathText({ text }: { text: string }) {
  const pieces = useMemo(
    () =>
      splitMath(text).map((piece) =>
        piece.kind === "math"
          ? { ...piece, html: katex.renderToString(piece.value, { throwOnError: false, strict: false }) }
          : { ...piece, html: null },
      ),
    [text],
  );
  return (
    <>
      {pieces.map((piece, index) =>
        piece.html === null ? (
          <Fragment key={index}>{piece.value}</Fragment>
        ) : (
          <span key={index} dangerouslySetInnerHTML={{ __html: piece.html }} />
        ),
      )}
    </>
  );
}
