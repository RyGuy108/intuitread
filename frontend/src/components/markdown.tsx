"use client";

import Link from "next/link";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import { markBareMath } from "@/lib/math-text";
import { usePaperTitles } from "@/lib/paper-titles";
import { resolveWikiTarget, WIKI_SCHEME, wikilinksToMarkdown } from "@/lib/wikilinks";

const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins = [rehypeKatex];

function urlTransform(url: string): string {
  return url.startsWith(WIKI_SCHEME) ? url : defaultUrlTransform(url);
}

/** Markdown with LaTeX math and [[links]] to other papers in the library. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const papers = usePaperTitles();
  return (
    <div className={`markdown ${className ?? ""}`}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        urlTransform={urlTransform}
        components={{
          a({ href, children }) {
            if (href?.startsWith(WIKI_SCHEME)) {
              const target = decodeURIComponent(href.slice(WIKI_SCHEME.length));
              const id = resolveWikiTarget(target, papers);
              return id ? (
                <Link className="wikiLink" href={`/papers/${id}`}>
                  {children}
                </Link>
              ) : (
                <span className="wikiLink missing" title={`No paper titled “${target}” in your library yet`}>
                  {children}
                </span>
              );
            }
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {wikilinksToMarkdown(markBareMath(text))}
      </ReactMarkdown>
    </div>
  );
}
