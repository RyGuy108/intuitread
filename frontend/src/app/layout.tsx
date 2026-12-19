import type { Metadata, Viewport } from "next";
import Link from "next/link";

import "katex/dist/katex.min.css";
import "pdfjs-dist/web/pdf_viewer.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "IntuitRead",
  description: "Read, annotate and understand research papers, with explanations that cite the paper.",
};

export const viewport: Viewport = {
  themeColor: "#f3f1ea",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <a className="skipLink" href="#content">
          Skip to content
        </a>
        <header className="runningHead">
          <Link className="brand" href="/" aria-label="IntuitRead library">
            IntuitRead
          </Link>
        </header>
        <main id="content">{children}</main>
      </body>
    </html>
  );
}
