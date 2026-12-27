"use client";

import { Fragment, useMemo } from "react";

import { later } from "@/lib/later";
import { splitMath } from "@/lib/math-text";

const katexLater = later(() => import("katex"));

/** A title, term or abstract with its LaTeX formulas set as math. */
export function MathText({ text }: { text: string }) {
  const pieces = useMemo(() => splitMath(text), [text]);
  return (
    <>
      {pieces.map((piece, index) =>
        piece.kind === "math" ? <Formula key={index} latex={piece.value} /> : <Fragment key={index}>{piece.value}</Fragment>,
      )}
    </>
  );
}

/** Loads what sets formulas only where there is one. */
function Formula({ latex }: { latex: string }) {
  const katex = katexLater.use();
  const html = useMemo(
    () => (katex && katex !== "failed" ? katex.default.renderToString(latex, { throwOnError: false, strict: false }) : null),
    [katex, latex],
  );
  return html === null ? <>{latex}</> : <span dangerouslySetInnerHTML={{ __html: html }} />;
}
