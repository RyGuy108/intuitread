"use client";

import katex from "katex";
import type { MathfieldElement } from "mathlive";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * A visual equation editor for notes, like the one in Google Docs: pick symbols from the palette
 * or type (e.g. "alpha", "x^2", "/" for a fraction) and see the equation as you build it. The
 * result goes into the note as LaTeX ($...$), which the note renders with KaTeX.
 *
 * In a template, #? is an empty slot, #@ takes the symbol before the cursor, and #0 takes the
 * current selection.
 */
const GROUPS: Array<{ name: string; items: string[] }> = [
  {
    name: "Greek",
    items: [
      "\\alpha", "\\beta", "\\gamma", "\\delta", "\\epsilon", "\\theta", "\\lambda", "\\mu",
      "\\pi", "\\sigma", "\\tau", "\\phi", "\\psi", "\\omega", "\\Gamma", "\\Delta", "\\Theta",
      "\\Lambda", "\\Sigma", "\\Phi", "\\Psi", "\\Omega",
    ],
  },
  {
    name: "Operations",
    items: [
      "\\frac{#0}{#?}", "#@^{#?}", "#@_{#?}", "\\sqrt{#0}", "\\sqrt[#?]{#0}", "\\pm", "\\times",
      "\\div", "\\cdot", "\\circ", "\\otimes", "\\oplus", "\\cup", "\\cap", "\\setminus",
    ],
  },
  {
    name: "Relations",
    items: [
      "=", "\\neq", "<", ">", "\\leq", "\\geq", "\\approx", "\\sim", "\\equiv", "\\propto",
      "\\in", "\\notin", "\\subset", "\\subseteq", "\\perp", "\\parallel",
    ],
  },
  {
    name: "Calculus",
    items: [
      "\\sum_{#?}^{#?}", "\\prod_{#?}^{#?}", "\\int_{#?}^{#?}", "\\iint", "\\oint",
      "\\lim_{#?\\to#?}", "\\frac{d#?}{d#?}", "\\frac{\\partial#?}{\\partial#?}", "\\partial",
      "\\nabla", "\\infty", "\\forall", "\\exists", "\\mathbb{E}", "\\mathbb{R}", "\\log",
    ],
  },
  {
    name: "Arrows",
    items: [
      "\\to", "\\leftarrow", "\\leftrightarrow", "\\Rightarrow", "\\Leftarrow", "\\Leftrightarrow",
      "\\mapsto", "\\uparrow", "\\downarrow",
    ],
  },
  {
    name: "Brackets & accents",
    items: [
      "\\left(#0\\right)", "\\left[#0\\right]", "\\left\\{#0\\right\\}", "\\left|#0\\right|",
      "\\left\\langle#0\\right\\rangle", "\\left\\lVert#0\\right\\rVert", "\\hat{#@}",
      "\\bar{#@}", "\\vec{#@}", "\\dot{#@}", "\\tilde{#@}", "\\mathbf{#@}",
      "\\begin{pmatrix}#?&#?\\\\#?&#?\\end{pmatrix}",
    ],
  },
];

function preview(template: string): string {
  const latex = template.replace(/#[?@0]/g, "\\square");
  return katex.renderToString(latex, { throwOnError: false, output: "html" });
}

/** Turns the editor's LaTeX into note Markdown. */
export function wrapEquation(latex: string, display: boolean): string {
  const body = latex.trim();
  if (!body) return "";
  return display ? `\n$$\n${body}\n$$\n` : `$${body}$`;
}

let mathlive: Promise<typeof import("mathlive")> | null = null;
function loadMathLive() {
  mathlive ??= import("mathlive").then((module) => {
    // Fonts are copied into /public by scripts/copy-pdf-worker.mjs; no sounds.
    module.MathfieldElement.fontsDirectory = "/mathlive-fonts";
    module.MathfieldElement.soundsDirectory = null;
    return module;
  });
  return mathlive;
}

export function EquationBuilder({
  initial = "",
  onInsert,
  onClose,
}: {
  initial?: string;
  onInsert: (markdown: string) => void;
  onClose: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const field = useRef<MathfieldElement | null>(null);
  const [latex, setLatex] = useState(initial);
  const [group, setGroup] = useState(0);
  const [display, setDisplay] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadMathLive().then(
      ({ MathfieldElement }) => {
        if (cancelled || !host.current) return;
        const mf = new MathfieldElement();
        mf.mathVirtualKeyboardPolicy = "manual";
        mf.smartFence = true;
        mf.setAttribute("aria-label", "Equation");
        mf.value = initial;
        mf.addEventListener("input", () => setLatex(mf.getValue("latex")));
        host.current.replaceChildren(mf);
        field.current = mf;
        requestAnimationFrame(() => mf.focus());
      },
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
      field.current?.remove();
      field.current = null;
    };
  }, [initial]);

  function insertSymbol(template: string) {
    const mf = field.current;
    if (mf) {
      mf.insert(template, { focus: true, selectionMode: "placeholder", format: "latex" });
      setLatex(mf.getValue("latex"));
    } else {
      setLatex((current) => `${current}${template.replace(/#[?@0]/g, "{}")}`);
    }
  }

  function setFromSource(value: string) {
    setLatex(value);
    if (field.current) field.current.value = value;
  }

  const insert = () => {
    const markdown = wrapEquation(latex, display);
    if (markdown) onInsert(markdown);
    onClose();
  };

  return createPortal(
    <div
      className="modalBackdrop"
      onMouseDown={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
      onMouseUp={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onMouseMove={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onClose();
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) insert();
      }}
    >
      <div className="equationBuilder" role="dialog" aria-modal="true" aria-label="Insert equation">
        <div className="equationHead">
          <h2>Insert equation</h2>
          <div className="modeSwitch small" role="radiogroup" aria-label="Equation layout">
            <button role="radio" aria-checked={!display} className={!display ? "active" : ""} onClick={() => setDisplay(false)}>
              Inline
            </button>
            <button role="radio" aria-checked={display} className={display ? "active" : ""} onClick={() => setDisplay(true)}>
              Own line
            </button>
          </div>
        </div>
        <div className="symbolGroups" role="tablist" aria-label="Symbols">
          {GROUPS.map((g, index) => (
            <button
              key={g.name}
              role="tab"
              aria-selected={group === index}
              className={group === index ? "active" : ""}
              onClick={() => setGroup(index)}
            >
              {g.name}
            </button>
          ))}
        </div>
        <div className="symbolGrid" role="tabpanel" aria-label={GROUPS[group].name}>
          {GROUPS[group].items.map((template) => (
            <button
              key={template}
              className="symbol"
              title={template.replace(/#[?@0]/g, "□")}
              aria-label={`Insert ${template.replace(/#[?@0]/g, "")}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insertSymbol(template)}
              dangerouslySetInnerHTML={{ __html: preview(template) }}
            />
          ))}
        </div>
        {failed ? (
          <p className="hint">The visual editor could not load. Type LaTeX below instead.</p>
        ) : (
          <div className="mathFieldHost" ref={host} />
        )}
        <p className="hint">
          Type to build the equation: <kbd>/</kbd> makes a fraction, <kbd>^</kbd> a superscript, <kbd>_</kbd> a
          subscript, and names like <code>alpha</code> or <code>sum</code> become symbols.
        </p>
        <label className="latexSource">
          <span className="label">LaTeX</span>
          <input value={latex} onChange={(event) => setFromSource(event.target.value)} spellCheck={false} />
        </label>
        <div className="tipActions">
          <button className="button small primary" onClick={insert} disabled={!latex.trim()}>
            Insert
          </button>
          <button className="button small" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
