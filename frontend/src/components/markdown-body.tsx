"use client";

import Link from "next/link";
import { useContext, useMemo } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import { markBareMath } from "@/lib/math-text";
import { NotedIn, usePaperTitles } from "@/lib/paper-titles";
import { linkTerms, TERM_SCHEME } from "@/lib/terms";
import { resolveWikiTarget, WIKI_SCHEME, wikilinksToMarkdown, wikiPage } from "@/lib/wikilinks";

import type { MarkdownProps } from "./markdown";

const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins = [rehypeKatex];

/** Links to papers by their id, in an answer about a list of papers or about the library. */
const PAPER_SCHEME = "paper:";
/** Links to the passages that an answer cites, by their number. */
const CITE_SCHEME = "cite:";
/** Links to the reader's notebooks by their id. */
const NOTEBOOK_SCHEME = "notebook:";
const KEPT = [WIKI_SCHEME, PAPER_SCHEME, NOTEBOOK_SCHEME, CITE_SCHEME, TERM_SCHEME];

function urlTransform(url: string): string {
  return KEPT.some((scheme) => url.startsWith(scheme)) ? url : defaultUrlTransform(url);
}

export function MarkdownBody({ text, className, renderPaper, renderNotebook, renderCitation, renderQuote, terms, renderTerm }: MarkdownProps) {
  const papers = usePaperTitles(useContext(NotedIn));
  const plugins = useMemo(() => (terms?.length ? [...remarkPlugins, linkTerms(terms)] : remarkPlugins), [terms]);
  const source = wikilinksToMarkdown(markBareMath(text));
  return (
    <div className={`markdown ${className ?? ""}`}>
      <ReactMarkdown
        remarkPlugins={plugins}
        rehypePlugins={rehypePlugins}
        urlTransform={urlTransform}
        components={{
          blockquote({ node, children }) {
            const { start, end } = node?.position ?? {};
            const drawn = renderQuote?.(source.slice(start?.offset ?? 0, end?.offset ?? 0));
            return <>{drawn ?? <blockquote>{children}</blockquote>}</>;
          },
          // Too wide for a panel or a phone, a table scrolls sideways by itself.
          table({ children }) {
            return (
              <div className="tableScroll">
                <table>{children}</table>
              </div>
            );
          },
          // Loading a picture tells its website that this was read, and whatever the address says. A
          // paper could talk the AI into that, so a picture is a link that the reader may open.
          img({ src, alt }) {
            const label = alt || "picture";
            return typeof src === "string" && src ? (
              <a href={src} target="_blank" rel="noreferrer">
                {label}
              </a>
            ) : (
              <>{label}</>
            );
          },
          a({ href, children }) {
            if (href?.startsWith(WIKI_SCHEME)) {
              const target = decodeURIComponent(href.slice(WIKI_SCHEME.length));
              const id = resolveWikiTarget(target, papers);
              const page = wikiPage(target);
              return id ? (
                <Link className="wikiLink" href={`/papers/${id}${page ? `?page=${page}` : ""}`}>
                  {children}
                </Link>
              ) : (
                <span className="wikiLink missing" title={`No paper titled “${target}” in your library yet`}>
                  {children}
                </span>
              );
            }
            if (href?.startsWith(PAPER_SCHEME)) {
              const id = href.slice(PAPER_SCHEME.length);
              if (renderPaper) return <>{renderPaper(id, children)}</>;
              return papers.some((p) => p.id === id) ? <Link href={`/papers/${id}`}>{children}</Link> : <>{children}</>;
            }
            if (href?.startsWith(NOTEBOOK_SCHEME)) {
              const id = href.slice(NOTEBOOK_SCHEME.length);
              return <>{renderNotebook ? renderNotebook(id, children) : <Link href={`/notebooks/${id}`}>{children}</Link>}</>;
            }
            if (href?.startsWith(TERM_SCHEME)) {
              return <>{renderTerm?.(Number(href.slice(TERM_SCHEME.length)), children) ?? children}</>;
            }
            if (href?.startsWith(CITE_SCHEME)) {
              return <>{renderCitation?.(Number(href.slice(CITE_SCHEME.length)), children) ?? children}</>;
            }
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
