import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "katex/dist/katex.min.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "IntuitRead",
  description: "Read, annotate and understand research papers, with explanations that cite the paper.",
};

export const viewport: Viewport = {
  themeColor: "#f7f7f6",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <a className="skipLink" href="#content">
          Skip to content
        </a>
        <main id="content">{children}</main>
      </body>
    </html>
  );
}
