import type { Metadata } from "next";

import { SharedNotebookPage } from "@/components/shared-notebook";

export const metadata: Metadata = { title: "Shared notebook · IntuitRead", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function Page() {
  return <SharedNotebookPage />;
}
