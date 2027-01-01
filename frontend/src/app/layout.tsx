import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/noto-sans";
import "@fontsource-variable/source-serif-4";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "katex/dist/katex.min.css";
import "./globals.css";
import "./notebook.css";
import "./desktop.css";
import { AccountGate } from "@/components/account-gate";
import { FeedbackRoot } from "@/components/feedback";
import { TrashedNote } from "@/components/trashed-note";
import { WindowLinks } from "@/components/window-links";
import { api } from "@/lib/api";
import { earlyScript } from "@/lib/early";
import { DEFAULT_THEME, THEME_BOOT_SCRIPT, THEME_COLORS } from "@/lib/theme";

export const metadata: Metadata = {
  title: "IntuitRead",
  description: "Read, annotate and understand research papers, with explanations that cite the paper.",
};

export const viewport: Viewport = {
  themeColor: THEME_COLORS[DEFAULT_THEME],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // The boot script sets data-theme before React hydrates, so the attribute can differ from the server's.
    <html lang="en" data-theme={DEFAULT_THEME} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: earlyScript(api) }} />
      </head>
      <body>
        <WindowLinks />
        <a className="skipLink" href="#content">
          Skip to content
        </a>
        <main id="content">
          <AccountGate>{children}</AccountGate>
        </main>
        <FeedbackRoot />
        <TrashedNote />
      </body>
    </html>
  );
}
